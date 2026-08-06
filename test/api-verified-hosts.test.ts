import { describe, it, expect } from 'vitest';
import { isApiVerifiedHost, willRunApi, applyApiRouting } from '../src/shared/api-verified-hosts';
import type { Script, RunResult } from '../src/shared/types';

function script(partial: Partial<Script>): Script {
  return {
    id: 'x', name: 'x', targetUrl: 'https://example.com/x', steps: [],
    archive: { folderName: 'x' }, schedule: { timeOfDay: '' },
    createdAt: 0, updatedAt: 0, runs: [],
    ...partial,
  } as Script;
}

const apiSuccessRun = { status: 'success', mode: 'api', downloadedFiles: [], startedAt: 0 } as unknown as RunResult;

describe('isApiVerifiedHost', () => {
  it('已验证域名 → true', () => {
    expect(isApiVerifiedHost('https://sycm.taobao.com/x')).toBe(true);
    expect(isApiVerifiedHost('https://ad.xiaohongshu.com/x')).toBe(true);
    expect(isApiVerifiedHost('https://compass.jinritemai.com/shop/overview')).toBe(true);
  });

  it('1688 生意参谋两个子域 → true（2026-08-06 加种子；此前走「新平台候选」= click）', () => {
    expect(isApiVerifiedHost('https://sycm.1688.com/ms/home/home')).toBe(true);
    expect(isApiVerifiedHost('https://work.1688.com/home/index.htm')).toBe(true);
    // 后缀匹配不能把 not1688.com 这种带进来
    expect(isApiVerifiedHost('https://not1688.com/x')).toBe(false);
  });

  it('compass 视频导出路径 → 被排除 → false（只能走 click）', () => {
    expect(isApiVerifiedHost('https://compass.jinritemai.com/shop/video/cooperate?x=1')).toBe(false);
    expect(isApiVerifiedHost('https://compass.jinritemai.com/shop/video/overview')).toBe(false);
  });

  it('新平台 / 坏 URL → false', () => {
    expect(isApiVerifiedHost('https://some-new-erp.com/x')).toBe(false);
    expect(isApiVerifiedHost('not a url')).toBe(false);
  });
});

describe('willRunApi', () => {
  it('全局闸关 → false', () => {
    expect(willRunApi(script({ targetUrl: 'https://sycm.taobao.com/x' }), false)).toBe(false);
  });

  it('已验证平台 + auto → API', () => {
    expect(willRunApi(script({ targetUrl: 'https://sycm.taobao.com/x' }), true)).toBe(true);
  });

  it('compass 视频 + auto → click（核心修复：不再误走 API）', () => {
    expect(willRunApi(script({ targetUrl: 'https://compass.jinritemai.com/shop/video/cooperate' }), true)).toBe(false);
  });

  it('新平台 + auto → click', () => {
    expect(willRunApi(script({ targetUrl: 'https://new-erp.com/x' }), true)).toBe(false);
  });

  it('新平台但有 API 成功史 → 不降级、继续 API', () => {
    expect(willRunApi(script({ targetUrl: 'https://new-erp.com/x', runs: [apiSuccessRun] }), true)).toBe(true);
  });

  it('replayMode=click 强制 click（即便已验证平台）', () => {
    expect(willRunApi(script({ targetUrl: 'https://sycm.taobao.com/x', replayMode: 'click' }), true)).toBe(false);
  });

  it('replayMode=api 强制 API（即便新平台 / compass 视频）', () => {
    expect(willRunApi(script({ targetUrl: 'https://new-erp.com/x', replayMode: 'api' }), true)).toBe(true);
    expect(willRunApi(script({ targetUrl: 'https://compass.jinritemai.com/shop/video/x', replayMode: 'api' }), true)).toBe(true);
  });
});

// ⚠️ 必须放最后：applyApiRouting 改的是模块级运行时名单（全局态），会影响后续测试。
describe('applyApiRouting（服务器名单覆盖运行时）', () => {
  it('用服务器名单覆盖（替换、非合并）', () => {
    applyApiRouting(['my-erp.com'], undefined);
    expect(isApiVerifiedHost('https://my-erp.com/x')).toBe(true);
    expect(isApiVerifiedHost('https://sycm.taobao.com/x')).toBe(false); // 种子被替换掉了
  });

  it('空名单不清空（保留当前）', () => {
    applyApiRouting([], undefined);
    expect(isApiVerifiedHost('https://my-erp.com/x')).toBe(true); // 还是上一步的
  });

  it('坏 regex 不炸、保留当前排除', () => {
    expect(() => applyApiRouting(undefined, ['^bad(regex', '^also\\.bad\\.com/x/'])).not.toThrow();
    expect(isApiVerifiedHost('https://my-erp.com/x')).toBe(true); // 域名没动
  });

  it('排除路径覆盖生效', () => {
    applyApiRouting(['blocked.com'], ['^blocked\\.com/secret/']);
    expect(isApiVerifiedHost('https://blocked.com/ok')).toBe(true);
    expect(isApiVerifiedHost('https://blocked.com/secret/x')).toBe(false);
  });
});
