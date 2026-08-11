// license 校验的「挂起」防护 + popup 的缓存优先渲染(2026-08-10 Carl 实遇)。
//
// 现场:服务器好好的(外网 /api/license/me 秒回 401),Carl 的 popup 却弹
// 「无法连接服务器 / 服务器可能临时维护中」。黑洞代理下确定性复现,分岔是:
//   - 网络**立刻拒绝** → fetchLicense 秒回 unreachable → 走缓存/宽限,界面正常;
//   - 网络**挂起不响应** → fetch 永远不 settle(原来没有任何 timeout)→ popup 干等
//     到自己的超时墙 → 对用户说服务器可能维护中,而服务器根本没事。
// 修法 = fetch 加 8 秒超时按不可达处理(A) + popup 先用缓存渲染再后台刷新(B)。
//
// 🔴 B 的红线:付费闸的及时性不许退化。Carl 手动开通后,用户关掉重开 popup 必须
//    很快看到已激活——所以后台那发 forceFresh 不能省,15 秒轮询也不能省。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { getLicenseStatus } from '../src/background/license';

const AUTH_KEY = 'webxport.auth';
const CACHE_KEY = 'webxport.license.cache';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let store: Record<string, unknown> = {};
let fetchMock: ReturnType<typeof vi.fn>;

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
    runtime: { getManifest: () => ({ version: '0.0.0-test' }) },
  };
}

function login(): void {
  store[AUTH_KEY] = { token: 'tok-1', email: 'u@example.com', name: null, loggedInAt: Date.now() };
}

function cacheVerified(ageMs: number, expiresAt: number | null, tier = 'lifetime'): void {
  store[CACHE_KEY] = {
    lastVerifiedAt: Date.now() - ageMs,
    lastAttemptAt: Date.now() - ageMs,
    active: { tier, expiresAt },
  };
}

/** 网络挂起：fetch 永远不 settle，只有 abort 信号能把它掀翻（= 真实的黑洞网络）。 */
function serverHangs(): void {
  fetchMock.mockImplementation((_url: string, init?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('AbortError')));
    })
  );
}

function serverRefuses(): void {
  fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
}

function serverReturns(status: number, body?: unknown): void {
  fetchMock.mockImplementation(async () => ({
    status, ok: status >= 200 && status < 300, json: async () => body,
  }));
}

beforeEach(() => {
  installChrome();
  fetchMock = vi.fn();
  (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// ── A. fetch 挂起时不再永远等下去 ──────────────────────────────────────
describe('A · 网络挂起 → 8 秒超时按不可达处理', () => {
  it('🔴 有缓存：超时后走缓存（stale），不是干等，也不是判失效', async () => {
    vi.useFakeTimers();
    login(); cacheVerified(1 * HOUR, null); serverHangs();
    // 6h 内缓存是新鲜的，这里要的是 forceFresh 那条路（popup 打开时走的就是它）
    const p = getLicenseStatus({ forceFresh: true });
    await vi.advanceTimersByTimeAsync(8_100);
    const s = await p;
    expect(s.kind).toBe('active');
    expect(s.kind === 'active' && s.stale).toBe(true);
  });

  it('🔴 超时时间 = 8 秒：7.5 秒时还没结论，8.1 秒时有了', async () => {
    vi.useFakeTimers();
    login(); cacheVerified(1 * HOUR, null); serverHangs();
    let settled = false;
    const p = getLicenseStatus({ forceFresh: true }).then((s) => { settled = true; return s; });
    await vi.advanceTimersByTimeAsync(7_500);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    await p;
    expect(settled).toBe(true);
  });

  it('无缓存 + 挂起：超时后给「没验证过」，而不是永远不返回', async () => {
    vi.useFakeTimers();
    login(); serverHangs();
    const p = getLicenseStatus({ forceFresh: true });
    await vi.advanceTimersByTimeAsync(8_100);
    const s = await p;
    expect(s.kind).toBe('invalid');
  });

  it('宽限期用完（8 天没验过）+ 挂起：超时后判过期，宽限不无限续', async () => {
    vi.useFakeTimers();
    login(); cacheVerified(8 * DAY, null); serverHangs();
    const p = getLicenseStatus({ forceFresh: true });
    await vi.advanceTimersByTimeAsync(8_100);
    expect((await p).kind).toBe('expired');
  });
});

describe('A · 不误伤正常路径', () => {
  it('服务器正常秒回 → active，且没等满超时', async () => {
    login(); cacheVerified(1 * HOUR, null);
    serverReturns(200, { active: { tier: 'lifetime', expiresAt: null } });
    const s = await getLicenseStatus({ forceFresh: true });
    expect(s.kind).toBe('active');
    expect(s.kind === 'active' && s.stale).toBe(false);
  });

  it('立刻拒绝（断网）行为不变：有缓存照样放行', async () => {
    login(); cacheVerified(1 * HOUR, null); serverRefuses();
    const s = await getLicenseStatus({ forceFresh: true });
    expect(s.kind).toBe('active');
    expect(s.kind === 'active' && s.stale).toBe(true);
  });

  it('401 仍然是登录失效，不会被超时逻辑吞掉', async () => {
    login(); serverReturns(401);
    expect((await getLicenseStatus({ forceFresh: true })).kind).toBe('invalid');
  });

  it('缓存新鲜（6h 内）且不 forceFresh → 根本不打网络', async () => {
    login(); cacheVerified(1 * HOUR, null); serverHangs();
    const s = await getLicenseStatus();
    expect(s.kind).toBe('active');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('请求真的带了 abort signal（不是加了常量没接线）', async () => {
    login(); cacheVerified(1 * HOUR, null);
    serverReturns(200, { active: { tier: 'lifetime', expiresAt: null } });
    await getLicenseStatus({ forceFresh: true });
    const init = fetchMock.mock.calls[0][1] as { signal?: AbortSignal };
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

// ── B/C. popup 侧接线（源码结构锁，照 frozen-url.test.ts 先例）────────────
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const app = readFileSync(join(SRC, 'popup', 'App.tsx'), 'utf8');
const licenseSrc = readFileSync(join(SRC, 'background', 'license.ts'), 'utf8');

describe('B · popup 缓存优先渲染 + 后台刷新', () => {
  it('挂载时先要一次「不 forceFresh」的 license（缓存渲染，不打网络）', () => {
    expect(app).toMatch(/void getLicense\(\)\.then\(\(l\) => setLicense\(\(prev\) => prev \?\? l\)\)/);
  });

  it('🔴 后台那发 forceFresh 还在（付费闸及时性靠它，不许省）', () => {
    expect(app).toMatch(/void getLicense\(\{ forceFresh: true \}\)\.then\(setLicense\)/);
  });

  it('缓存那发只填空不覆盖（forceFresh 先回来时不被旧值盖掉）', () => {
    expect(app).toContain('setLicense((prev) => prev ?? l)');
  });

  it('🔴 开通后能自动解锁：非 active 时每 15 秒 forceFresh 重验，且回来就重渲', () => {
    const eff = app.slice(app.indexOf('// v0.3.2: 锁屏状态下加速 license 重验'));
    const body = eff.slice(0, eff.indexOf('}, [license?.kind]);'));
    expect(body).toMatch(/license\.kind === 'active'\) return/); // active 不轮询
    expect(body).toMatch(/getLicense\(\{ forceFresh: true \}\)/);
    expect(body).toMatch(/setLicense\(fresh\)/);
    expect(body).toMatch(/setInterval\(tick, 15_000\)/);
  });

  it('超时墙的阈值 > license fetch 超时（让真实状态先到，墙别抢跑）', () => {
    const wallMs = Number(/setTimeout\(\(\) => setStalled\(true\), (\d+)_?(\d*)\)/.exec(app)!.slice(1).join(''));
    const fetchMs = Number(/FETCH_TIMEOUT_MS = (\d+)_?(\d*)/.exec(licenseSrc)!.slice(1).join(''));
    expect(fetchMs).toBe(8000);
    expect(wallMs).toBeGreaterThan(fetchMs);
  });
});

describe('C · 那面墙不再暗示服务器坏了', () => {
  const wall = app.slice(app.indexOf('function NetworkErrorWall'), app.indexOf('function InvalidLicenseWall'));

  it('不再说「服务器可能临时维护中」这种把锅甩给服务器的话', () => {
    expect(wall).not.toContain('临时维护');
    expect(wall).not.toContain('无法连接服务器');
  });

  it('告诉用户导出照常跑（这是他最该知道的一句）', () => {
    expect(wall).toMatch(/定时任务/);
    expect(wall).toMatch(/不受影响/);
    expect(wall).toMatch(/照常跑/);
  });

  it('给了能自己动手的下一步（打开站点自查 + 代理嫌疑）', () => {
    expect(wall).toContain('webxport.cn');
    expect(wall).toMatch(/代理|VPN/);
    expect(wall).toContain('重试');
  });

  it('🔴 「连不上」走网络墙，不再顶着「登录验证失败」的标题（新用户第一次就撞这格）', () => {
    const branch = app.slice(app.indexOf("if (license.kind === 'invalid')"));
    const head = branch.slice(0, branch.indexOf('<InvalidLicenseWall'));
    expect(head).toContain("license.reason.includes('无法连接服务器')");
    expect(head).toContain('<NetworkErrorWall');
  });

  it('真的登录失效（token 被撤销）仍走重新登录，没被一起吞掉', () => {
    expect(app).toContain('<InvalidLicenseWall');
    expect(licenseSrc).toContain('登录已失效，请重新登录');
  });

  it('说人话：没有破折号、没有对冲词', () => {
    const text = wall.replace(/className="[^"]*"/g, '');
    expect(text).not.toContain('——');
    expect(text).not.toMatch(/可能大概|也许|似乎/);
  });
});
