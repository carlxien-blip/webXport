// 用户登录态。webxport.cn 的 /extension-login 页面在用户完成 magic-link 登录
// 后，通过 chrome.runtime.sendMessage(extId, { type: 'webxport-auth', ... })
// 把 bearer token 推过来；这里负责存、用、清。
//
// 替代了旧的"激活码"流程——会员状态从「账号」派生，不再从「码」派生。

import { API_BASE } from '../shared/api-base';

const KEY = 'webxport.auth';
/** 退出时一并清掉 license.ts 维护的缓存，避免换账号后短时间内显示旧账号的会员状态。
 *  跨模块常量按字符串硬编码——这两个 key 由各自模块拥有，不引互相依赖。 */
const LICENSE_CACHE_KEY = 'webxport.license.cache';

export interface AuthState {
  token: string;
  email: string;
  /** 可空：用户暂未在 dashboard 设置 display name。 */
  name: string | null;
  /** 本地记录的登录时间，用于显示「已登录 N 天」之类。 */
  loggedInAt: number;
}

export async function getAuth(): Promise<AuthState | null> {
  const out = await chrome.storage.local.get(KEY);
  const s = out[KEY] as Partial<AuthState> | undefined;
  if (!s || typeof s.token !== 'string' || typeof s.email !== 'string') return null;
  return {
    token: s.token,
    email: s.email,
    name: s.name ?? null,
    loggedInAt: s.loggedInAt ?? Date.now(),
  };
}

export async function saveAuth(token: string, email: string, name: string | null): Promise<AuthState> {
  // 换账号时清掉旧 license 缓存，避免新账号在 6h 缓存窗口内读到旧账号的会员状态。
  // clearAuth() 已经会清这个 key，但用户不走 logout 直接换账号时走的是 saveAuth()，
  // 不清的话 popup 会显示 新email + 旧会员天数，用户感知为"老账号没切干净"。
  await chrome.storage.local.remove(LICENSE_CACHE_KEY);
  const state: AuthState = { token, email, name, loggedInAt: Date.now() };
  await chrome.storage.local.set({ [KEY]: state });
  for (const cb of authChangeListeners) {
    try { cb('login'); } catch (e) { console.error('[auth] listener error:', e); }
  }
  return state;
}

type AuthChangeKind = 'login' | 'logout';
const authChangeListeners: ((kind: AuthChangeKind) => void)[] = [];

/** Register a callback for login/logout events. Used by cloud-sync to flush
 *  the dirty queue when auth becomes available. */
export function onAuthChange(cb: (kind: AuthChangeKind) => void): void {
  authChangeListeners.push(cb);
}

export async function clearAuth(): Promise<void> {
  await chrome.storage.local.remove([KEY, LICENSE_CACHE_KEY]);
  for (const cb of authChangeListeners) {
    try { cb('logout'); } catch (e) { console.error('[auth] listener error:', e); }
  }
}

/** 撤销服务器端 token + 清本地。即使后端不可达也强制清本地——本地
 *  state 是真相，留着只会迷惑用户。 */
export async function logout(): Promise<void> {
  const auth = await getAuth();
  if (auth) {
    try {
      await fetch(`${API_BASE}/api/auth/extension-token/revoke`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
      });
    } catch (e) {
      console.warn('[auth] revoke failed (ignored, clearing local anyway):', e);
    }
  }
  await clearAuth();
}

/** 必须和 manifest.json 的 externally_connectable.matches 一致——这里再校验
 *  一遍是 defense-in-depth：哪天 manifest 写错或 Chrome 行为有 bug，这条防线
 *  也不会让陌生站点能塞 token 进来。 */
const ALLOWED_SENDER_PREFIXES = [
  'https://webxport.cn/',
  'https://www.webxport.cn/',
  'http://39.105.33.77:8080/',
  'http://localhost:3000/',
];

function isAllowedSender(url: string | undefined): boolean {
  if (!url) return false;
  return ALLOWED_SENDER_PREFIXES.some((p) => url.startsWith(p));
}

/** 监听 webxport.cn 来的登录消息。注册一次，进程生命周期内有效。 */
export function installAuthListener(): void {
  chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
    if (!isAllowedSender(sender.url)) {
      console.warn('[auth] rejected message from unexpected origin:', sender.url);
      sendResponse({ ok: false, error: 'untrusted_origin' });
      return false;
    }
    if (!msg || typeof msg !== 'object' || (msg as { type?: string }).type !== 'webxport-auth') {
      sendResponse({ ok: false, error: 'unknown_message' });
      return false;
    }
    console.log('[auth] received auth msg from:', sender.url);

    const m = msg as { token?: unknown; email?: unknown; name?: unknown };
    if (typeof m.token !== 'string' || typeof m.email !== 'string') {
      sendResponse({ ok: false, error: 'invalid_payload' });
      return false;
    }
    const name = typeof m.name === 'string' ? m.name : null;
    saveAuth(m.token, m.email, name)
      .then(() => sendResponse({ ok: true }))
      .catch((e: Error) => sendResponse({ ok: false, error: e.message }));
    return true; // 异步响应
  });
}
