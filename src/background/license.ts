// 会员状态：从「账号」派生，不再从「激活码」派生。
//
// 用户路径：popup 点登录 → webxport.cn 走完 magic-link → token 推回扩展
// （见 src/background/auth.ts）→ 这里用 token 调 /api/license/me 拿订阅状态。
//
// 缓存策略（沿用之前的）：
//   - 验证成功 → 缓存 6 小时；过期再用时同步重验
//   - 后端不可达 → 用旧缓存继续放行，最多 7 天宽限
//   - 后端 401（token 失效）→ 立即标记 invalid，提示重新登录

import { getAuth, clearAuth } from './auth';
import { API_BASE } from '../shared/api-base';
import { PRICING_SENTENCE } from '../shared/pricing';

const CACHE_KEY = 'webxport.license.cache';
const REVERIFY_MS = 6 * 60 * 60 * 1000;
const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

interface CachedLicense {
  lastVerifiedAt: number;
  lastAttemptAt: number;
  active: ServerLicense | null;
}

interface ServerLicense {
  tier: string;
  /** ms epoch, null = perpetual (we don't issue these but the schema allows it) */
  expiresAt: number | null;
}

export type LicenseStatus =
  | { kind: 'unactivated' } // 未登录
  | { kind: 'active'; tier: string; daysLeft: number; expiresAt: number | null; stale: boolean }
  | { kind: 'expired'; expiredAt: number | null }
  | { kind: 'invalid'; reason: string };

/**
 * @param opts.forceFresh 跳过 6h 缓存直接打服务器。
 *   用在 popup 锁屏状态（试用过期 / unactivated）——用户刚付完款需要立即看到解锁，
 *   不能等 6h 缓存过期。Default false（其他路径继续享受缓存）。
 */
export async function getLicenseStatus(opts?: { forceFresh?: boolean }): Promise<LicenseStatus> {
  const auth = await getAuth();
  if (!auth) return { kind: 'unactivated' };

  const cache = await readCache();
  const now = Date.now();
  const cacheAge = cache ? now - cache.lastVerifiedAt : Infinity;

  if (opts?.forceFresh || cacheAge > REVERIFY_MS) {
    const fresh = await fetchLicense(auth.token);
    if (fresh.kind === 'ok') {
      await writeCache({ lastVerifiedAt: now, lastAttemptAt: now, active: fresh.active });
      return interpret(fresh.active, false);
    }
    if (fresh.kind === 'unauthorized') {
      // token 失效（被后台撤销或被换） → 强制重新登录
      // clearAuth 顺手也清了 license 缓存，下次登录会重拉
      await clearAuth();
      return { kind: 'invalid', reason: '登录已失效，请重新登录' };
    }
    // 网络挂 → 看是否还在 7 天宽限期内
    if (cache) {
      await writeCache({ ...cache, lastAttemptAt: now });
      if (now - cache.lastVerifiedAt > OFFLINE_GRACE_MS) {
        return { kind: 'expired', expiredAt: cache.active?.expiresAt ?? null };
      }
      return interpret(cache.active, true);
    }
    return { kind: 'invalid', reason: '无法连接服务器，且未验证过' };
  }

  return interpret(cache!.active, false);
}

/** MCP gate. */
export async function isMcpAllowed(): Promise<boolean> {
  const s = await getLicenseStatus();
  return s.kind === 'active';
}

/** 定时任务闸。判定和 MCP 完全一样（只认 active），所以上面那套宽容原样继承：
 *  服务器不可达 / 5xx / 429 时用旧缓存放行 7 天，绝不能因为我们的机器抖一下
 *  就把付费用户的定时导出全停掉。
 *
 *  话为什么写在这儿：定时任务没有界面，这串字就是用户唯一看得到的解释，
 *  跟判定放一个家，测试能一起锁住（popup 那面墙用户不一定会去开）。 */
export async function checkScheduledRun(): Promise<{ ok: true } | { ok: false; message: string }> {
  const s = await getLicenseStatus();
  if (s.kind === 'active') return { ok: true };
  if (s.kind === 'unactivated') {
    return {
      ok: false,
      message: 'webXport 还没登录，定时任务这次没跑。打开插件登录回来，明天它会自己接着跑，不用你重新设置。',
    };
  }
  if (s.kind === 'invalid') {
    return {
      ok: false,
      message: `定时任务这次没跑，${s.reason}。在插件里登录回来，明天它会自己接着跑，不用你重新设置。`,
    };
  }
  return {
    ok: false,
    message: `7 天试用已经结束，定时任务这次没跑。打开 webXport 插件开通（${PRICING_SENTENCE}），明天它会自己接着跑，不用你重新设置。`,
  };
}

type FetchResult =
  | { kind: 'ok'; active: ServerLicense | null }
  | { kind: 'unauthorized' }
  | { kind: 'unreachable' };

/** license 校验请求的超时。没有它时，网络「挂起」（DNS 黑洞 / 代理吞包 / 刚睡醒
 *  网络栈没恢复）会让这次 fetch 永远不 settle，popup 干等到自己的超时墙，弹一句
 *  「服务器可能临时维护中」——服务器其实好好的（2026-08-10 Carl 实遇，黑洞代理下
 *  已确定性复现）。超时按「不可达」处理，走缓存 + 7 天宽限，跟断网同一条路。
 *  8 秒：比 popup 的等待阈值短，让真实状态先到，墙就不会弹。 */
const FETCH_TIMEOUT_MS = 8_000;

async function fetchLicense(token: string): Promise<FetchResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}/api/license/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ctl.signal,
    });
    if (res.status === 401) return { kind: 'unauthorized' };
    if (!res.ok) {
      // 5xx / 429 → 当作不可达，让宽限期接管
      return { kind: 'unreachable' };
    }
    const data = await res.json() as {
      active: { tier: string; expiresAt: string | null } | null;
    };
    if (!data.active) return { kind: 'ok', active: null };
    return {
      kind: 'ok',
      active: {
        tier: data.active.tier,
        expiresAt: data.active.expiresAt ? Date.parse(data.active.expiresAt) : null,
      },
    };
  } catch {
    // 网络错误、超时 abort 一律算不可达（有缓存就用缓存，没缓存才说没验证过）
    return { kind: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

function interpret(active: ServerLicense | null, stale: boolean): LicenseStatus {
  if (!active) {
    // 已登录但没有任何 active license → 试用过期 / 未付费
    return { kind: 'expired', expiredAt: null };
  }
  const now = Date.now();
  if (active.expiresAt && now >= active.expiresAt) {
    return { kind: 'expired', expiredAt: active.expiresAt };
  }
  const daysLeft = active.expiresAt
    ? Math.max(0, Math.ceil((active.expiresAt - now) / 86_400_000))
    : 365;
  return {
    kind: 'active',
    tier: active.tier,
    daysLeft,
    expiresAt: active.expiresAt,
    stale,
  };
}

async function readCache(): Promise<CachedLicense | null> {
  const out = await chrome.storage.local.get(CACHE_KEY);
  return (out[CACHE_KEY] as CachedLicense | undefined) ?? null;
}

async function writeCache(c: CachedLicense): Promise<void> {
  await chrome.storage.local.set({ [CACHE_KEY]: c });
}
