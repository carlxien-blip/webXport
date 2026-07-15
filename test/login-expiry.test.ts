// 登录过期识别（2026-07 alimama 报错潮）：失败后看 tab 是否停在登录页 / 错误串里
// 有没有平台的「未登录」文本，命中就在天书报错**前面**加人话——原始报错必须保留在后
// （诊断库回查 + 站侧分类器认签名都靠原始串）。红线：只识别+提示，绝不替用户登录。

import { describe, it, expect } from 'vitest';
import { detectLoginExpiry } from '../src/shared/login-expiry';

const ALIMAMA = 'https://one.alimama.com/index.html#!/report/index';

describe('detectLoginExpiry — 信号 1：失败时 tab 停在登录页', () => {
  it('alimama 403 后跳 #!/login/index：人话在前 + 原始报错原样保留', () => {
    const raw = 'API replay: chain 1: submit HTTP 403; click fallback: 超时未找到元素（30000ms）：#mx_47453 > span';
    const msg = detectLoginExpiry(
      raw,
      'https://one.alimama.com/index.html#!/login/index?redirectUrl=xxx',
      ALIMAMA
    );
    expect(msg).toContain('登录已过期');
    expect(msg).toContain('one.alimama.com');
    // 原始串必须完整保留（诊断库/分类器要认），且人话在原始报错前面
    expect(msg).toContain(raw);
    expect(msg!.indexOf('登录已过期')).toBeLessThan(msg!.indexOf(raw));
  });

  it('跳到 login.taobao.com 也命中', () => {
    expect(detectLoginExpiry('随便什么错', 'https://login.taobao.com/member/login.jhtml', 'https://sycm.taobao.com/portal/home'))
      .toContain('登录已过期');
  });

  it('普通页面 URL 不命中（比如 hash 路由不含 login）', () => {
    expect(detectLoginExpiry('submit HTTP 500', 'https://one.alimama.com/index.html#!/report/index', ALIMAMA)).toBeNull();
  });
});

describe('detectLoginExpiry — 信号 2：错误串里的「未登录」文本', () => {
  it('sycm code 5810 "You must login system first."：人话在前 + 原始报错保留', () => {
    const raw = 'API replay: chain 1: poll exhausted (last response: {"code":5810,"msg":"You must login system first."})';
    const msg = detectLoginExpiry(raw, undefined, 'https://sycm.taobao.com/portal/home');
    expect(msg).toContain('登录已过期');
    expect(msg).toContain('sycm.taobao.com');
    expect(msg).toContain(raw);
  });

  it('中文「请先登录」也命中，原始串保留', () => {
    const msg = detectLoginExpiry('{"msg":"请先登录"}', undefined, ALIMAMA);
    expect(msg).toContain('登录已过期');
    expect(msg).toContain('{"msg":"请先登录"}');
  });
});

describe('detectLoginExpiry — 不误伤', () => {
  it('普通失败（选择器超时、无登录信号）保持原样返回 null', () => {
    expect(detectLoginExpiry(
      'API replay: chain 1: submit HTTP 403; click fallback: 超时未找到元素（30000ms）：#trigger_mx_5150 > div',
      'https://one.alimama.com/index.html#!/report/index',
      ALIMAMA
    )).toBeNull();
  });

  it('tabUrl 缺失（tab 已关）+ 无文本信号 → null', () => {
    expect(detectLoginExpiry('No current window', undefined, ALIMAMA)).toBeNull();
  });

  it('targetUrl 解析不了时提示仍可用（用「该平台」占位）', () => {
    expect(detectLoginExpiry('请先登录', undefined, '不是url')).toContain('该平台');
  });
});
