// Regression tests 锁定 URL 提取行为。
//
// 修过的真实 bug：
//   2026-05-31 京东 jdsz.jd.com 报 "poll exhausted"——服务器已经返回 fileUrl
//   但值是协议相对 URL（`//storage.jd.com/...`），旧代码 `!startsWith('//')` 把它排除掉了。
//   修法：识别 `//host/path` 形态，自动补 `https:`。

import { describe, it, expect } from 'vitest';
import { extractDownloadableUrl, resolveUrl, isListyResponse, findUrlForTask } from '../src/background/url-extractor';
import { DEFAULT_RULES } from '../src/shared/rules';

const KEYS = DEFAULT_RULES.downloadableUrlKeys;
const opts = { submitOrigin: 'https://example.com', keys: KEYS };

// 真实场景：京东 jdsz.jd.com 2026-05-31 报错时返回的 poll response（user 355014110@qq.com）
const JD_REAL_RESPONSE = {
  header: { code: 0, desc: 'success' },
  body: {
    data: [{
      fileUrl: '//storage.jd.com/sz-store/jdsz/2442122052888014848/582204_test.xlsx?Expires=1780285378&AccessKey=O64jARnoIXcJA45S&Signature=6qiotKKaia3g6sLt4bEUZL71JvQ%3D',
    }],
    size: null,
    cache: false,
    traceId: null,
    uuid: null,
  },
  errors: null,
};

describe('resolveUrl', () => {
  it('passes through absolute https URL unchanged', () => {
    expect(resolveUrl('https://cdn.example.com/file.xlsx', 'https://api.example.com')).toBe(
      'https://cdn.example.com/file.xlsx',
    );
  });

  it('passes through absolute http URL unchanged', () => {
    expect(resolveUrl('http://cdn.example.com/file.xlsx', 'https://api.example.com')).toBe(
      'http://cdn.example.com/file.xlsx',
    );
  });

  it('补 https: 给协议相对 URL（京东 bug 核心修复）', () => {
    expect(resolveUrl('//storage.jd.com/path/file.xlsx', 'https://api.example.com')).toBe(
      'https://storage.jd.com/path/file.xlsx',
    );
  });

  it('保留路径相对 URL 的 query string', () => {
    expect(resolveUrl('/api/dl?id=123', 'https://api.example.com')).toBe(
      'https://api.example.com/api/dl?id=123',
    );
  });

  it('路径相对 URL 拼到 submitOrigin', () => {
    expect(resolveUrl('/api/file', 'https://shopee.cn')).toBe('https://shopee.cn/api/file');
  });

  it('submitOrigin 为空时路径相对 URL 原样返回（让 fetch 报错）', () => {
    expect(resolveUrl('/api/file', '')).toBe('/api/file');
  });

  it('单独 `//` 不当协议相对（长度不够）', () => {
    // length=2，应该走 fallback
    expect(resolveUrl('//', 'https://api.example.com')).toBe('//');
  });
});

describe('extractDownloadableUrl - 京东 case（核心修复验证）', () => {
  it('🎯 京东 poll response 必须返回 fileUrl 字段值（已补 https:）', () => {
    const url = extractDownloadableUrl(JD_REAL_RESPONSE, opts);
    expect(url).toBe(
      'https://storage.jd.com/sz-store/jdsz/2442122052888014848/582204_test.xlsx?Expires=1780285378&AccessKey=O64jARnoIXcJA45S&Signature=6qiotKKaia3g6sLt4bEUZL71JvQ%3D',
    );
  });

  it('简化的协议相对 URL fileUrl', () => {
    expect(
      extractDownloadableUrl({ fileUrl: '//cdn.example.com/x.xlsx' }, opts),
    ).toBe('https://cdn.example.com/x.xlsx');
  });

  it('协议相对 URL 在嵌套结构里也能找到', () => {
    expect(
      extractDownloadableUrl(
        { body: { data: [{ fileUrl: '//cdn.example.com/y.csv' }] } },
        opts,
      ),
    ).toBe('https://cdn.example.com/y.csv');
  });
});

describe('extractDownloadableUrl - 既有行为不能破', () => {
  it('https:// 绝对 URL 正常工作', () => {
    expect(
      extractDownloadableUrl({ url: 'https://cdn.example.com/file.xlsx' }, opts),
    ).toBe('https://cdn.example.com/file.xlsx');
  });

  it('/path 相对 URL 走 submitOrigin', () => {
    expect(
      extractDownloadableUrl(
        { download_url: '/api/pas/v1/direct_download/?export_id=abc' },
        { submitOrigin: 'https://shopee.cn', keys: KEYS },
      ),
    ).toBe('https://shopee.cn/api/pas/v1/direct_download/?export_id=abc');
  });

  it('多个候选 key 时第一个匹配的胜出', () => {
    expect(
      extractDownloadableUrl({ url: 'https://a.com/1.xlsx', fileUrl: 'https://b.com/2.xlsx' }, opts),
    ).toBe('https://a.com/1.xlsx');
  });

  it('字符串直接是带签名参数的 URL', () => {
    expect(
      extractDownloadableUrl(
        { random_key: 'https://oss.com/file?Signature=abc&Expires=123' },
        opts,
      ),
    ).toBe('https://oss.com/file?Signature=abc&Expires=123');
  });

  it('字符串直接是带 .xlsx 的 URL（即使不在 key 列表里）', () => {
    expect(
      extractDownloadableUrl({ misc_field: 'https://cdn.example.com/report.xlsx' }, opts),
    ).toBe('https://cdn.example.com/report.xlsx');
  });

  it('CDN 域名也能识别', () => {
    expect(
      extractDownloadableUrl(
        { url: 'https://my-bucket.oss-cn-hangzhou.aliyuncs.com/file' },
        opts,
      ),
    ).toBe('https://my-bucket.oss-cn-hangzhou.aliyuncs.com/file');
  });
});

describe('extractDownloadableUrl - 不能误报', () => {
  it('对象里没 URL 返回 null', () => {
    expect(extractDownloadableUrl({ a: 1, b: 'hello' }, opts)).toBe(null);
  });

  it('null / undefined 返回 null', () => {
    expect(extractDownloadableUrl(null, opts)).toBe(null);
    expect(extractDownloadableUrl(undefined, opts)).toBe(null);
  });

  it('纯数字 / 布尔不当 URL', () => {
    expect(extractDownloadableUrl(123, opts)).toBe(null);
    expect(extractDownloadableUrl(true, opts)).toBe(null);
  });

  it('非 URL 形态字符串（即使在 url key 上）不当 URL', () => {
    expect(extractDownloadableUrl({ url: 'just a description text' }, opts)).toBe(null);
  });

  it('单独的 `//` 不被当 URL', () => {
    expect(extractDownloadableUrl({ random: '//' }, opts)).toBe(null);
  });

  it('单独 `/` 不被当 URL', () => {
    expect(extractDownloadableUrl({ random: '/' }, opts)).toBe(null);
  });
});

describe('isListyResponse', () => {
  it('数组 ≥2 个带 id 字段 = listy', () => {
    expect(isListyResponse([{ id: 1 }, { id: 2 }])).toBe(true);
    expect(isListyResponse([{ task_id: 'a' }, { task_id: 'b' }])).toBe(true);
  });

  it('单个对象 = 不 listy（即使带 id）', () => {
    expect(isListyResponse({ id: 1, url: 'https://x.com' })).toBe(false);
  });

  it('数组只有 1 项 = 不 listy', () => {
    expect(isListyResponse([{ id: 1 }])).toBe(false);
  });

  it('数组项都不带 id = 不 listy', () => {
    expect(isListyResponse([{ name: 'a' }, { name: 'b' }])).toBe(false);
  });

  it('listy 嵌套在 body 里也能识别', () => {
    expect(isListyResponse({ body: { tasks: [{ id: 1 }, { id: 2 }] } })).toBe(true);
  });
});

describe('findUrlForTask - listy 响应里按 task_id 匹配', () => {
  it('找到对应 task 的 URL', () => {
    const resp = {
      tasks: [
        { task_id: '111', fileUrl: 'https://a.com/1.xlsx' },
        { task_id: '222', fileUrl: 'https://b.com/2.xlsx' },
      ],
    };
    expect(findUrlForTask(resp, '222', opts)).toEqual({ found: true, url: 'https://b.com/2.xlsx' });
  });

  it('找到 task 但 URL 还没出来（任务进行中）', () => {
    const resp = {
      tasks: [
        { task_id: '111', status: 'pending' },
      ],
    };
    expect(findUrlForTask(resp, '111', opts)).toEqual({ found: true, url: null });
  });

  it('task_id 不在响应里', () => {
    const resp = { tasks: [{ task_id: '111' }] };
    expect(findUrlForTask(resp, '999', opts)).toEqual({ found: false, url: null });
  });

  it('协议相对 URL 也能匹配（京东 listy 场景）', () => {
    const resp = {
      data: [
        { taskId: 'X', fileUrl: '//storage.jd.com/file.xlsx' },
      ],
    };
    expect(findUrlForTask(resp, 'X', opts)).toEqual({
      found: true,
      url: 'https://storage.jd.com/file.xlsx',
    });
  });
});
