// 远程规则拉取 + 缓存。每天一次从 webxport.cn 拉最新 RuleSet，校验后落
// chrome.storage.local；启动时先用缓存，再异步刷新。任何失败都安全回退到
// 扩展自带的 DEFAULT_RULES——坏规则推下来不会让用户的脚本跑挂。

import { setRemoteRules, validateRuleSet, type RuleSet } from '../shared/rules';
import { API_BASE } from '../shared/api-base';
import { getOrCreateDeviceId } from './device-id';

const STORAGE_KEY = 'webxport.rules.cache';
const STORAGE_LAST_GOOD_KEY = 'webxport.rules.lastGood';
const REFRESH_ALARM = 'webxport.rules.refresh';
const REFRESH_PERIOD_MIN = 24 * 60; // once per day

interface CachedRules {
  fetchedAt: number;
  rules: RuleSet;
}

async function readCache(key: string): Promise<CachedRules | null> {
  const out = await chrome.storage.local.get(key);
  const v = out[key] as CachedRules | undefined;
  if (!v?.rules) return null;
  if (!validateRuleSet(v.rules)) return null;
  return v;
}

async function writeCache(key: string, rules: RuleSet): Promise<void> {
  await chrome.storage.local.set({ [key]: { fetchedAt: Date.now(), rules } });
}

/** Boot path. Apply best-available cached rules synchronously-ish, then
 *  kick off a background refresh. Never throws. */
export async function initRulesLoader(): Promise<void> {
  // 1. Try the most recent cache first (could be from today's earlier fetch)
  const fresh = await readCache(STORAGE_KEY);
  if (fresh) {
    setRemoteRules(fresh.rules);
    console.log('[rules-loader] applied cached rules version=', fresh.rules.version);
  } else {
    // 2. Fall back to last-known-good cache (in case latest got corrupted)
    const lastGood = await readCache(STORAGE_LAST_GOOD_KEY);
    if (lastGood) {
      setRemoteRules(lastGood.rules);
      console.log('[rules-loader] applied last-good rules version=', lastGood.rules.version);
    } else {
      console.log('[rules-loader] no cached rules; using bundled DEFAULT_RULES');
    }
  }

  // 3. Schedule periodic refresh
  const existing = await chrome.alarms.get(REFRESH_ALARM);
  if (!existing) {
    await chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: REFRESH_PERIOD_MIN });
  }
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === REFRESH_ALARM) void refreshRules();
  });

  // 4. Fire one refresh now (async, doesn't block startup)
  void refreshRules();
}

async function refreshRules(): Promise<void> {
  // installId = deviceId（每个 Chrome / storage 一个，装机时生成）。
  // 服务器拿它哈希分桶决定服 stable 还是 canary，所以同一台机器永远拿到同
  // 通道，不会今天 stable 明天 canary 翻来覆去。
  // （profile 现在是 opt-in 可空，不能再当 installId。）
  let installId = '';
  try { installId = await getOrCreateDeviceId(); } catch {}
  const url = installId
    ? `${API_BASE}/api/rules?installId=${encodeURIComponent(installId)}`
    : `${API_BASE}/api/rules`;

  let resp: Response;
  try {
    resp = await fetch(url, { method: 'GET' });
  } catch (e) {
    console.log('[rules-loader] refresh failed (network):', (e as Error).message);
    return;
  }
  if (!resp.ok) {
    console.log('[rules-loader] refresh failed: HTTP', resp.status);
    return;
  }
  let payload: unknown;
  try {
    payload = await resp.json();
  } catch {
    console.log('[rules-loader] refresh failed: invalid JSON');
    return;
  }
  if (!validateRuleSet(payload)) {
    console.warn('[rules-loader] remote rules failed validation; keeping current');
    return;
  }
  await writeCache(STORAGE_KEY, payload);
  // Mark as last-good only if the rules pass validation AND we successfully
  // apply them (cache miss case: lastGood update happens after current adopts)
  await writeCache(STORAGE_LAST_GOOD_KEY, payload);
  setRemoteRules(payload);
  const ch = resp.headers.get('X-Rules-Channel') ?? 'stable';
  console.log(`[rules-loader] adopted remote rules version=${payload.version} channel=${ch}`);
}
