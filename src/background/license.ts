// 激活码：远端验证（webxport.cn 后端）。本地缓存结果。
//
// 用户路径：webxport.cn 注册 → 点开始试用 / 付款 → 拿到 XXXX-XXXX-XXXX-XXXX → 粘贴进扩展。
//
// 缓存策略：
//   - 验证成功 → 缓存 6 小时；过 6 小时再用时后台异步重验
//   - 后端不可达 → 用旧缓存继续放行，最多 7 天宽限期（避免后端挂了用户跟着挂）
//   - 后端返回 invalid → 立即标记失效，不留宽限

const API_BASE = 'http://39.105.33.77:8080';
const KEY = 'webxport.license';
const REVERIFY_MS = 6 * 60 * 60 * 1000;
const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredLicense {
  code: string;
  /** Last successful verify against backend (ms epoch). null = never succeeded. */
  lastVerifiedAt: number | null;
  /** Last time we tried to reach backend at all (success or network error). */
  lastAttemptAt: number;
  /** Cached server reply from last success. */
  cached: VerifyReply | null;
}

interface VerifyReply {
  valid: boolean;
  reason?: string;
  tier?: string;
  expiresAt: number | null;
}

export type LicenseStatus =
  | { kind: 'unactivated' }
  | { kind: 'active'; tier: string; daysLeft: number; expiresAt: number | null; stale: boolean }
  | { kind: 'expired'; expiredAt: number | null }
  | { kind: 'invalid'; reason: string };

export async function getLicenseStatus(): Promise<LicenseStatus> {
  const stored = await readStored();
  if (!stored) return { kind: 'unactivated' };

  const now = Date.now();
  const cacheAge = stored.lastVerifiedAt === null ? Infinity : now - stored.lastVerifiedAt;

  // 缓存过期 → 同步重验。如果是首次也走这条。
  if (cacheAge > REVERIFY_MS) {
    const fresh = await verifyOnce(stored.code);
    if (fresh) {
      await writeStored({ ...stored, lastVerifiedAt: now, lastAttemptAt: now, cached: fresh });
      return interpretReply(fresh, false);
    }
    // 网络挂 → 看是否还在 7 天宽限期内
    await writeStored({ ...stored, lastAttemptAt: now });
    if (!stored.cached) {
      return { kind: 'invalid', reason: '无法连接验证服务器，且未验证过' };
    }
    if (stored.lastVerifiedAt && now - stored.lastVerifiedAt > OFFLINE_GRACE_MS) {
      return { kind: 'expired', expiredAt: stored.cached.expiresAt };
    }
    return interpretReply(stored.cached, true);
  }

  // 缓存还新鲜 → 直接用
  if (!stored.cached) return { kind: 'invalid', reason: '无缓存' };
  return interpretReply(stored.cached, false);
}

/** 用户在 popup 粘贴激活码时调用。同步去后端验证一次。 */
export async function applyLicense(code: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = code.trim();
  if (!trimmed) return { ok: false, reason: '激活码为空' };

  const reply = await verifyOnce(trimmed);
  if (!reply) return { ok: false, reason: '无法连接验证服务器，请检查网络后重试' };
  if (!reply.valid) {
    return { ok: false, reason: humanizeReason(reply.reason) };
  }
  const now = Date.now();
  await writeStored({
    code: trimmed,
    lastVerifiedAt: now,
    lastAttemptAt: now,
    cached: reply,
  });
  return { ok: true };
}

export async function clearPaidLicense(): Promise<void> {
  await chrome.storage.local.remove(KEY);
}

/** MCP gate. */
export async function isMcpAllowed(): Promise<boolean> {
  const s = await getLicenseStatus();
  return s.kind === 'active';
}

async function verifyOnce(code: string): Promise<VerifyReply | null> {
  try {
    const res = await fetch(`${API_BASE}/api/license/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) {
      // 429 / 5xx 当作"暂时不可达"，让宽限期接管
      if (res.status === 429 || res.status >= 500) return null;
      // 4xx 其他错误（400 invalid_json / missing_code）当成 invalid
      return { valid: false, reason: `server ${res.status}`, expiresAt: null };
    }
    const data = await res.json();
    return {
      valid: !!data.valid,
      reason: data.reason,
      tier: data.tier,
      expiresAt: data.expiresAt ? Date.parse(data.expiresAt) : null,
    };
  } catch {
    return null;
  }
}

function interpretReply(reply: VerifyReply, stale: boolean): LicenseStatus {
  if (!reply.valid) {
    if (reply.reason === 'expired') return { kind: 'expired', expiredAt: reply.expiresAt };
    return { kind: 'invalid', reason: humanizeReason(reply.reason) };
  }
  const now = Date.now();
  if (reply.expiresAt && now >= reply.expiresAt) {
    return { kind: 'expired', expiredAt: reply.expiresAt };
  }
  const daysLeft = reply.expiresAt
    ? Math.max(0, Math.ceil((reply.expiresAt - now) / 86_400_000))
    : 365;
  return {
    kind: 'active',
    tier: reply.tier ?? 'pro',
    daysLeft,
    expiresAt: reply.expiresAt,
    stale,
  };
}

function humanizeReason(reason: string | undefined): string {
  switch (reason) {
    case 'not_found': return '激活码不存在，请检查是否抄错';
    case 'revoked': return '激活码已被撤销';
    case 'expired': return '激活码已过期';
    case 'missing_code': return '激活码为空';
    case 'invalid_json': return '请求格式错误';
    default: return reason ?? '激活码无效';
  }
}

async function readStored(): Promise<StoredLicense | null> {
  const out = await chrome.storage.local.get(KEY);
  const s = out[KEY] as Partial<StoredLicense> | undefined;
  if (!s || typeof s.code !== 'string') return null;
  return {
    code: s.code,
    lastVerifiedAt: s.lastVerifiedAt ?? null,
    lastAttemptAt: s.lastAttemptAt ?? 0,
    cached: s.cached ?? null,
  };
}

async function writeStored(s: StoredLicense): Promise<void> {
  await chrome.storage.local.set({ [KEY]: s });
}
