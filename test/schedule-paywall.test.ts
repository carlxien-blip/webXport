// 付费墙第三扇门：定时任务（2026-08-06）。
//
// popup 到期后整个 UI 换成锁屏、MCP 在 dispatch 拦，只有 alarm 那条路一直直通
// runScript——生产库里真有试用到期的用户还在天天跑存量定时脚本。
//
// 这里锁死的性质，按重要性排：
//   A. 【防误伤】服务器不可达 / 5xx / 429 → 用旧缓存放行（7 天宽限期）。
//      我们的机器抖一下就停掉付费用户的定时导出，代价远大于放过几个白嫖的。
//   B. 【防误伤】缓存还新鲜（6h 内）时根本不打服务器，服务器死透也照跑。
//   C. 真过期 / 没登录 / 登录失效 → 拦，且给的是人话，不是 license invalid。
//   D. 宽限期也过完了 → 拦（宽限是缓冲，不是永久豁免）。
//   E. 拦下来必须留痕 + 用户看得到：写运行历史，且 popup 的 humanizeError 原样透出。
//
// 判定全程复用 license.ts 的 getLicenseStatus，没有第二套逻辑。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { checkScheduledRun } from '../src/background/license';

const AUTH_KEY = 'webxport.auth';
const CACHE_KEY = 'webxport.license.cache';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let store: Record<string, unknown> = {};
let fetchMock: ReturnType<typeof vi.fn>;

/** chrome.storage.local 的最小可用替身（license.ts / auth.ts 只用 get/set/remove）。 */
function installChrome(): void {
  store = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) if (k in store) out[k] = store[k];
          return out;
        },
        set: async (obj: Record<string, unknown>) => { Object.assign(store, obj); },
        remove: async (keys: string | string[]) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
        },
      },
    },
  };
}

function login(): void {
  store[AUTH_KEY] = { token: 'tok-1', email: 'u@example.com', name: null, loggedInAt: Date.now() };
}

/** 写一条「上次验证成功」的缓存。ageMs = 距今多久验证的。 */
function cacheVerified(ageMs: number, expiresAt: number | null, tier = 'earlybird'): void {
  store[CACHE_KEY] = {
    lastVerifiedAt: Date.now() - ageMs,
    lastAttemptAt: Date.now() - ageMs,
    active: expiresAt === null && tier === 'none' ? null : { tier, expiresAt },
  };
}

function serverReturns(status: number, body?: unknown): void {
  fetchMock.mockImplementation(async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  }));
}

function serverUnreachable(): void {
  fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
}

beforeEach(() => {
  installChrome();
  fetchMock = vi.fn();
  (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
});

afterEach(() => { vi.restoreAllMocks(); });

// ── A/B. 防误伤：服务器出问题绝不停付费用户 ──────────────────────────────

describe('防误伤（最重要）：服务器不可达时定时任务照跑', () => {
  it('fetch 直接抛（断网 / DNS 挂 / 服务器宕机）+ 3 天前验过 → 放行', async () => {
    login();
    cacheVerified(3 * DAY, Date.now() + 300 * DAY);
    serverUnreachable();
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('license 接口 500 → 当作不可达，放行', async () => {
    login();
    cacheVerified(3 * DAY, Date.now() + 300 * DAY);
    serverReturns(500);
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('license 接口 429（限流）→ 当作不可达，放行', async () => {
    login();
    cacheVerified(3 * DAY, Date.now() + 300 * DAY);
    serverReturns(429);
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('502 也一样放行（5xx 整段都算不可达）', async () => {
    login();
    cacheVerified(6 * DAY, null);
    serverReturns(502);
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('宽限期最后一刻（6 天 23 小时前验过）仍然放行', async () => {
    login();
    cacheVerified(7 * DAY - HOUR, Date.now() + 300 * DAY);
    serverUnreachable();
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('缓存还新鲜（1 小时前验过）→ 根本不打服务器，服务器死透也照跑', async () => {
    login();
    cacheVerified(HOUR, Date.now() + 300 * DAY);
    serverUnreachable();
    expect(await checkScheduledRun()).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ── 正常放行 ────────────────────────────────────────────────────────────

describe('有效 license → 照跑', () => {
  it('¥49.9 买断（服务器给 expiresAt=null 的永久版）', async () => {
    login();
    serverReturns(200, { active: { tier: 'earlybird', expiresAt: null } });
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('试用期内（还剩 3 天）', async () => {
    login();
    const exp = new Date(Date.now() + 3 * DAY).toISOString();
    serverReturns(200, { active: { tier: 'trial', expiresAt: exp } });
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });

  it('试用只剩几分钟也照跑（没到点就是有效）', async () => {
    login();
    const exp = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    serverReturns(200, { active: { tier: 'trial', expiresAt: exp } });
    expect(await checkScheduledRun()).toEqual({ ok: true });
  });
});

// ── C/D. 该拦的拦住 ─────────────────────────────────────────────────────

describe('试用到期 → 拦住，并且说清为什么', () => {
  it('服务器说没有任何 active license（试用到期 / 没买）→ 拦', async () => {
    login();
    serverReturns(200, { active: null });
    const r = await checkScheduledRun();
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.message).toContain('定时任务这次没跑');
    expect(r.message).toContain('试用已经结束');
    expect(r.message).toContain('买断');
    // 用户最需要知道的第二件事：续上之后不用重设
    expect(r.message).toContain('自己接着跑');
    expect(r.message).toContain('不用你重新设置');
  });

  it('license 的 expiresAt 已经过去 → 拦', async () => {
    login();
    const exp = new Date(Date.now() - HOUR).toISOString();
    serverReturns(200, { active: { tier: 'trial', expiresAt: exp } });
    expect((await checkScheduledRun()).ok).toBe(false);
  });

  it('7 天宽限期用完（8 天前验过 + 服务器仍不可达）→ 拦', async () => {
    login();
    cacheVerified(8 * DAY, Date.now() + 300 * DAY);
    serverUnreachable();
    const r = await checkScheduledRun();
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.message).toContain('定时任务这次没跑');
  });

  it('缓存里那张 license 自己就过期了 + 服务器不可达 → 拦（宽限期不复活死 license）', async () => {
    login();
    cacheVerified(2 * DAY, Date.now() - DAY);
    serverUnreachable();
    expect((await checkScheduledRun()).ok).toBe(false);
  });
});

describe('没登录 / 登录失效 → 拦，话不一样', () => {
  it('压根没登录 → 让他去登录，不是让他掏钱', async () => {
    serverReturns(200, { active: { tier: 'earlybird', expiresAt: null } });
    const r = await checkScheduledRun();
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.message).toContain('还没登录');
    expect(r.message).toContain('定时任务这次没跑');
    expect(r.message).not.toContain('买断');
    expect(fetchMock).not.toHaveBeenCalled(); // 没 token 连问都不用问
  });

  it('token 被撤销（401）→ 拦 + 提示重新登录，且本地登录态被清掉', async () => {
    login();
    serverReturns(401);
    const r = await checkScheduledRun();
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.message).toContain('定时任务这次没跑');
    expect(r.message).toContain('登录已失效');
    expect(r.message).toContain('登录回来');
    expect(store[AUTH_KEY]).toBeUndefined();
  });
});

describe('三条文案的共同性质', () => {
  const collect = async (): Promise<string[]> => {
    const out: string[] = [];
    // 试用到期
    installChrome(); login(); serverReturns(200, { active: null });
    let r = await checkScheduledRun(); if (!r.ok) out.push(r.message);
    // 没登录
    installChrome();
    r = await checkScheduledRun(); if (!r.ok) out.push(r.message);
    // 登录失效
    installChrome(); login(); serverReturns(401);
    r = await checkScheduledRun(); if (!r.ok) out.push(r.message);
    return out;
  };

  it('三条都带同一个短语（popup 靠它原样透出，不许漂）', async () => {
    const msgs = await collect();
    expect(msgs).toHaveLength(3);
    for (const m of msgs) expect(m).toContain('定时任务这次没跑');
  });

  it('说人话：没有 license/invalid 这类黑话，没有破折号，没有 emoji', async () => {
    for (const m of await collect()) {
      expect(m).not.toMatch(/license|invalid|expired|error/i);
      expect(m).not.toContain('——');
      expect(m).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    }
  });

  it('三条都告诉用户「恢复之后自己接着跑」（不用重设定时）', async () => {
    for (const m of await collect()) expect(m).toContain('自己接着跑');
  });
});

// ── E. 接线守门 ─────────────────────────────────────────────────────────
// 同 run-gate.test.ts：background 模块在 node 里 import 不动（platform-report.ts
// 模块级就调 chrome.runtime.getManifest()），所以扫源码锁接线。

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const schedSrc = readFileSync(join(SRC, 'background', 'scheduler.ts'), 'utf8');
const appSrc = readFileSync(join(SRC, 'popup', 'App.tsx'), 'utf8');
const licenseSrc = readFileSync(join(SRC, 'background', 'license.ts'), 'utf8');

describe('接线①：alarm 真的过闸，而且拦在 runScript 之前', () => {
  it('scheduler 从 license.ts 拿判定，没有自造一套', () => {
    expect(schedSrc).toMatch(/import \{ checkScheduledRun \} from '\.\/license'/);
    expect(schedSrc).toMatch(/const gate = await checkScheduledRun\(\)/);
    // 全文件只有这一处 license 判定，且不许出现第二套（比如自己读缓存 / 自己判 expiresAt）
    expect(schedSrc).not.toMatch(/getLicenseStatus|expiresAt|webxport\.license\.cache/);
  });

  it('闸在 runScript 上游（拦住就 return，脚本一步都不跑）', () => {
    const gateIdx = schedSrc.indexOf('checkScheduledRun()');
    const runIdx = schedSrc.indexOf('await runScript(script)');
    expect(gateIdx).toBeGreaterThan(-1);
    expect(runIdx).toBeGreaterThan(gateIdx);
    const branch = schedSrc.slice(gateIdx, runIdx);
    expect(branch).toMatch(/if \(!gate\.ok\)/);
    expect(branch).toMatch(/\breturn;/);
  });
});

describe('接线②：拦下来留痕，用户看得见', () => {
  it('写进运行历史（popup「上次失败」+ MCP get_runs 同一条通道）', () => {
    expect(schedSrc).toMatch(/import \{[^}]*recordRunResult[^}]*\} from '\.\/storage'/);
    const gateIdx = schedSrc.indexOf('checkScheduledRun()');
    const branch = schedSrc.slice(gateIdx, schedSrc.indexOf('await runScript(script)'));
    expect(branch).toMatch(/recordRunResult\(script\.id, blocked\)/);
    expect(branch).toMatch(/error: gate\.message/);
    expect(branch).toMatch(/status: 'failed'/);
  });

  it('同一条理由不重复记（历史只有 10 条，别把真失败挤没）', () => {
    const gateIdx = schedSrc.indexOf('checkScheduledRun()');
    const branch = schedSrc.slice(gateIdx, schedSrc.indexOf('await runScript(script)'));
    expect(branch).toMatch(/last\.error === gate\.message/);
  });

  it('popup 把这串原样透出，不被 humanizeError 翻成「作者已收到诊断」', () => {
    const h = appSrc.slice(appSrc.indexOf('function humanizeError'));
    const body = h.slice(0, h.indexOf('\n}\n'));
    expect(body).toMatch(/if \(\/定时任务这次没跑\/\.test\(e\)\) return e;/);
    // 必须排在「登录已失效」那条前面，否则 401 那句会被翻成「去平台后台重新登录」
    expect(body.indexOf('定时任务这次没跑')).toBeLessThan(body.indexOf('5810'));
  });

  it('锁屏墙上也说一句（到期用户唯一会看到的界面）', () => {
    const w = appSrc.slice(appSrc.indexOf('function TrialExpiredWall'));
    const body = w.slice(0, w.indexOf('\n}\n'));
    expect(body).toMatch(/hasSchedules && \(/);
    expect(body).toContain('你的定时任务也停了');
    expect(body).toContain('不用你重新设置');
    // 只对真有定时脚本的人说
    expect(appSrc).toMatch(/hasSchedules=\{scripts\.some\(s => !!s\.schedule\.timeOfDay\)\}/);
  });
});

describe('接线③：拦下来不清 alarm（续上之后自动恢复）', () => {
  it('闸的分支里没有 chrome.alarms.clear', () => {
    const gateIdx = schedSrc.indexOf('checkScheduledRun()');
    expect(gateIdx).toBeGreaterThan(-1); // 闸没了的话下面的切片会变空 = 白过
    const branch = schedSrc.slice(gateIdx, schedSrc.indexOf('await runScript(script)'));
    expect(branch).not.toContain('chrome.alarms.clear');
  });

  it('原有的两处 clear（脚本已删 / 跨 Profile）还在，没被顺手改掉', () => {
    const head = schedSrc.slice(0, schedSrc.indexOf('checkScheduledRun()'));
    expect(head.match(/chrome\.alarms\.clear\(alarm\.name\)/g)?.length).toBe(2);
  });
});

describe('接线④：MCP 那条路没有被重复拦', () => {
  it('license.ts 的两个闸各管各的（isMcpAllowed 给 MCP，checkScheduledRun 给 alarm）', () => {
    expect(licenseSrc).toMatch(/export async function isMcpAllowed/);
    expect(licenseSrc).toMatch(/export async function checkScheduledRun/);
    // runner.ts 不参与判定——MCP 在 dispatch 已经拦过，popup 有锁屏，
    // 在 runner 再拦一次等于三处判定漂移的起点
    const runnerSrc = readFileSync(join(SRC, 'background', 'runner.ts'), 'utf8');
    expect(runnerSrc).not.toMatch(/checkScheduledRun|isMcpAllowed|getLicenseStatus/);
  });
});
