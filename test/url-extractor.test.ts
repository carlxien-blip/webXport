// Regression tests 锁定 URL 提取行为。
//
// 修过的真实 bug：
//   2026-05-31 京东 jdsz.jd.com 报 "poll exhausted"——服务器已经返回 fileUrl
//   但值是协议相对 URL（`//storage.jd.com/...`），旧代码 `!startsWith('//')` 把它排除掉了。
//   修法：识别 `//host/path` 形态，自动补 `https:`。

import { describe, it, expect } from 'vitest';
import { extractDownloadableUrl, resolveUrl, isListyResponse, findUrlForTask, recordedLongId, findTaskIdByShape, pickTaskIdByDate, jdTaskListUrl, reportDateFromBody } from '../src/background/url-extractor';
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

// 京东商智「先建任务再轮询」导出的 taskId 形状识别——submit 返回新 taskId，但不在
// taskIdKeys 白名单里、19 位超 JS 安全整数。用录制 URL 里 taskId 的位数当模板去认。
describe('recordedLongId', () => {
  it('从京东 poll URL 抠出 19 位 taskId', () => {
    expect(recordedLongId([
      'https://szgateway.jd.com/api/common/downloadCenter/getFileLink.ajax?taskId=2444174730864615424',
    ])).toBe('2444174730864615424');
  });
  it('从 final storage URL 路径里抠出 taskId', () => {
    expect(recordedLongId([
      '',
      'https://storage.jd.com/sz-store/jdsz/2444174730864615424/file_2026-06-02_2026-06-02.xlsx?Signature=x',
    ])).toBe('2444174730864615424');
  });
  it('没有长数字时返回 null', () => {
    expect(recordedLongId(['https://x.com/a.ajax?type=spu', ''])).toBe(null);
  });
  it('短数字（日期 8 位 / 时间戳 13 位）不误当 taskId', () => {
    expect(recordedLongId(['https://x.com/dl?date=20260602&t=1780479915571'])).toBe(null);
  });
});

describe('findTaskIdByShape', () => {
  const recorded = '2444174730864615424'; // 19 位
  it('Case A：响应里有同位数的新 taskId（数字字面量，精度不丢）', () => {
    const raw = '{"code":0,"success":true,"data":2444174730864615999,"traceId":null}';
    expect(findTaskIdByShape(raw, recorded)).toBe('2444174730864615999');
  });
  it('Case A：新 taskId 是字符串也能认', () => {
    const raw = '{"code":0,"data":{"taskId":"2444174730900000001"},"traceId":null}';
    expect(findTaskIdByShape(raw, recorded)).toBe('2444174730900000001');
  });
  it('Case B：响应只回 success、没有同位数数字 → null（不误命中）', () => {
    const raw = '{"code":0,"success":true,"data":true,"traceId":null}';
    expect(findTaskIdByShape(raw, recorded)).toBe(null);
  });
  it('响应里只有旧 taskId（回显）时不返回它', () => {
    const raw = '{"data":2444174730864615424,"traceId":null}';
    expect(findTaskIdByShape(raw, recorded)).toBe(null);
  });
  it('时间戳/商品 ID 等不同位数的数字不误命中', () => {
    const raw = '{"otm":1780479915571,"masterId":590414,"spuId":10023678958482}';
    expect(findTaskIdByShape(raw, recorded)).toBe(null);
  });
  it('更长数字（20+ 位）不被切出 19 位子串', () => {
    // 24441747308646159991234 是 23 位——不能匹配成它的前 19 位
    const raw = '{"weird":24441747308646159991234,"data":true}';
    expect(findTaskIdByShape(raw, recorded)).toBe(null);
  });
  it('recordedId 为空时返回 null', () => {
    expect(findTaskIdByShape('{"data":123}', '')).toBe(null);
  });
});

// 京东商智下载中心列表（真实响应裁剪）——submit 不回 taskId，按 taskName 里的日期捞最新任务。
describe('pickTaskIdByDate（JD 下载中心列表，真实数据）', () => {
  const KEYS = ['task_id', 'taskId', 'taskID', 'id'];
  // 取自用户真机抓的 downloadCenter 列表（时间倒序，最新在前）
  const list = {
    header: { code: 0, desc: 'success' },
    body: {
      data: [
        { createTime: '2026-06-04 23:48:39', taskName: '582204_商品明细_离线_包括对比时间_分天下载_2026-06-03_2026-06-03', taskId: '2445082176493637632', taskStatues: 2 },
        { createTime: '2026-06-04 23:43:09', taskName: '582204_商品明细_离线_包括对比时间_分天下载_2026-06-03_2026-06-03', taskId: '2445079412255617024', taskStatues: 2 },
        { createTime: '2026-06-04 18:50:45', taskName: '582204_商品明细_离线_包括对比时间_分天下载_2026-06-02_2026-06-02', taskId: '2444932235535769600', taskStatues: 2 },
        { createTime: '2026-06-03 17:45:43', taskName: '582204_商品明细_离线_包括对比时间_分天下载_2026-06-02_2026-06-02', taskId: '2444174730864615424', taskStatues: 2 },
        { createTime: '2026-06-01 14:05:07', taskName: '582204_商品明细_离线_包括对比时间_分天下载_2026-05-31_2026-05-31', taskId: '2442614147247407104', taskStatues: 2 },
      ],
      traceId: null,
    },
    errors: null,
  };
  it('06-03 → 最新的那条 06-03 任务（列表第一条）', () => {
    expect(pickTaskIdByDate(list, '2026-06-03', KEYS)).toBe('2445082176493637632');
  });
  it('06-02 → 最新的 06-02（18:50 那条），不是录制时写死的旧 17:45', () => {
    expect(pickTaskIdByDate(list, '2026-06-02', KEYS)).toBe('2444932235535769600');
    expect(pickTaskIdByDate(list, '2026-06-02', KEYS)).not.toBe('2444174730864615424');
  });
  it('05-31 → 对应日期任务', () => {
    expect(pickTaskIdByDate(list, '2026-05-31', KEYS)).toBe('2442614147247407104');
  });
  it('列表里还没有该日期 → null（继续轮询）', () => {
    expect(pickTaskIdByDate(list, '2026-06-04', KEYS)).toBe(null);
  });
  it('taskId 是 19 位字符串，整段返回不丢精度', () => {
    expect(pickTaskIdByDate(list, '2026-06-03', KEYS)).toHaveLength(19);
  });
});

describe('jdTaskListUrl（从 getFileLink 推导下载中心列表接口）', () => {
  it('getFileLink.ajax?taskId=X → getTaskList.ajax（去掉 query）', () => {
    expect(jdTaskListUrl([
      'https://szgateway.jd.com/api/common/downloadCenter/getFileLink.ajax?taskId=2444174730864615424',
    ])).toBe('https://szgateway.jd.com/api/common/downloadCenter/getTaskList.ajax');
  });
  it('多个 poll 里只挑 getFileLink 那条', () => {
    expect(jdTaskListUrl([
      'https://szgateway.jd.com/api/common/foo/bar.ajax',
      'https://szgateway.jd.com/api/common/downloadCenter/getFileLink.ajax?taskId=9',
    ])).toBe('https://szgateway.jd.com/api/common/downloadCenter/getTaskList.ajax');
  });
  it('不是这个模式 → null', () => {
    expect(jdTaskListUrl(['https://x.com/api/export?id=1'])).toBe(null);
    expect(jdTaskListUrl([])).toBe(null);
  });
});

describe('reportDateFromBody（从 submit body 取报表日期）', () => {
  it('取 startDate（报表区间），不是 compareStartDate（对比区间）', () => {
    const body = JSON.stringify({
      proType: 'spu', startDate: '2026-06-03', endDate: '2026-06-03',
      compareStartDate: '2026-06-02', compareEndDate: '2026-06-02',
    });
    expect(reportDateFromBody(body)).toBe('2026-06-03');
  });
  it('字段顺序里 compare 在前也不会被误取', () => {
    const body = JSON.stringify({
      compareStartDate: '2026-06-02', startDate: '2026-06-03', endDate: '2026-06-03',
    });
    expect(reportDateFromBody(body)).toBe('2026-06-03');
  });
  it('非 JSON body 退回第一个日期', () => {
    expect(reportDateFromBody('begin=2026-06-03&end=2026-06-03')).toBe('2026-06-03');
  });
  it('空 body → null', () => {
    expect(reportDateFromBody(undefined)).toBe(null);
    expect(reportDateFromBody('{}')).toBe(null);
  });
});
