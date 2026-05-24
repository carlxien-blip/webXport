// 脚本成功跑通时，匿名上报 domain 到 webxport.cn。
// 只传域名，不传 URL / 数据 / 用户身份。用户可在 popup 设置里关闭。
//
// 这一份数据驱动 landing page 的「社区跑通平台」清单——用户越多，列表越长。
//
// 失败上报：脚本 API replay 失败时，把脱敏后的 chain + 最近日志发回 webxport.cn，
// Carl 第二天看后台决定要不要加规则。详见 reportFailedRun()。

import type { ApiChain, RunResult, Script } from '../shared/types';
import { getRecentLogs } from './log-buffer';

import { API_BASE } from '../shared/api-base';
const SETTINGS_KEY = 'webxport.settings';
const REPORTED_DOMAINS_KEY = 'webxport.reportedDomains';
const FAILURE_THROTTLE_KEY = 'webxport.failureThrottle';
const FAILURE_THROTTLE_MS = 60 * 60 * 1000; // 1 hour: don't spam same script+error
const EXTENSION_VERSION = chrome.runtime.getManifest().version;

interface Settings {
  /** Default true. User can disable in popup. */
  reportPlatforms: boolean;
  /** Default true. Anonymous failure diagnostics. */
  reportFailures: boolean;
  /** API replay 加速：开了用 chain 抓 API 走捷径，关了走传统 click 重放。
   *  默认 true 兼容 0.2 行为；popup 文案引导新用户关掉以免反爬变化 */
  apiReplayEnabled: boolean;
}

interface ReportedDomains {
  /** Set of domains we've already reported to the user via toast/notice.
   *  Server-side de-dup happens anyway; this is just to throttle UI notices. */
  notified: string[];
}

/** Call from runner after a successful run. Best-effort; never throws. */
export async function reportSuccessfulRun(targetUrl: string): Promise<{ firstTime: boolean; domain: string } | null> {
  const settings = await readSettings();
  if (!settings.reportPlatforms) return null;

  let domain: string;
  try {
    domain = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!domain) return null;

  // Fire-and-forget. We don't block the run on this.
  fetch(`${API_BASE}/api/platforms/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain }),
  }).catch(() => {
    // Network errors are expected (user offline, server down). Don't log
    // — would spam console for users on flaky networks.
  });

  // Track whether this is the first time we're reporting this domain locally,
  // so popup can show the "first time" notice exactly once per domain.
  const reported = await readReported();
  if (reported.notified.includes(domain)) {
    return { firstTime: false, domain };
  }
  await writeReported({ notified: [...reported.notified, domain] });
  return { firstTime: true, domain };
}

export async function readSettings(): Promise<Settings> {
  const out = await chrome.storage.local.get(SETTINGS_KEY);
  const s = out[SETTINGS_KEY] as Partial<Settings> | undefined;
  return {
    reportPlatforms: s?.reportPlatforms ?? true,
    reportFailures: s?.reportFailures ?? true,
    apiReplayEnabled: s?.apiReplayEnabled ?? true,
  };
}

export async function setReportPlatforms(enabled: boolean): Promise<void> {
  const current = await readSettings();
  await chrome.storage.local.set({
    [SETTINGS_KEY]: { ...current, reportPlatforms: enabled },
  });
}

export async function setReportFailures(enabled: boolean): Promise<void> {
  const current = await readSettings();
  await chrome.storage.local.set({
    [SETTINGS_KEY]: { ...current, reportFailures: enabled },
  });
}

export async function setApiReplayEnabled(enabled: boolean): Promise<void> {
  const current = await readSettings();
  await chrome.storage.local.set({
    [SETTINGS_KEY]: { ...current, apiReplayEnabled: enabled },
  });
}

// ─────────────────────────────────────────────────────────────────────
// 失败上报
// ─────────────────────────────────────────────────────────────────────

/** Fire after a failed API replay run. Best-effort; never throws.
 *  Sanitizes chain so query/body values are stripped — only keys + structure travel.
 *  Throttled by (script.id, error-prefix) for 1 hour to avoid spam. */
export async function reportFailedRun(
  script: Script,
  result: RunResult
): Promise<void> {
  const settings = await readSettings();
  if (!settings.reportFailures) return;
  if (!result.error) return;

  let domain: string;
  try {
    domain = new URL(script.targetUrl).hostname.toLowerCase();
  } catch {
    return;
  }

  // Throttle: same script + same error prefix within 1 hour → skip
  const errKey = result.error.slice(0, 80);
  const throttleId = script.id + '::' + errKey;
  const now = Date.now();
  const throttle = await readThrottle();
  if (throttle[throttleId] && now - throttle[throttleId] < FAILURE_THROTTLE_MS) return;
  throttle[throttleId] = now;
  // prune entries older than 24h
  for (const [k, ts] of Object.entries(throttle)) {
    if (now - ts > 24 * 60 * 60 * 1000) delete throttle[k];
  }
  await writeThrottle(throttle);

  const payload = {
    reportedAt: new Date(now).toISOString(),
    extensionVersion: EXTENSION_VERSION,
    domain,
    error: result.error.slice(0, 1000),
    chains: (script.apiChains ?? []).map(sanitizeChain),
    logs: getRecentLogs(80).map(e => ({
      level: e.level,
      ts: new Date(e.ts).toISOString(),
      message: e.message,
    })),
  };

  fetch(`${API_BASE}/api/diagnostics/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).catch(() => {
    // Silent failure — diagnostics report should never block runs.
  });
}

interface SanitizedReq {
  host: string;
  path: string;
  method: string;
  contentType?: string;
  /** Top-level body keys only — never values */
  bodyKeys?: string[];
  /** Query param keys only — never values */
  queryKeys?: string[];
}

interface SanitizedChain {
  confidence: 'high' | 'medium' | 'low';
  submit?: SanitizedReq;
  polls: SanitizedReq[];
  final: SanitizedReq;
  reasons: string[];
}

function sanitizeChain(c: ApiChain): SanitizedChain {
  return {
    confidence: c.confidence,
    submit: c.submit ? sanitizeReq(c.submit) : undefined,
    polls: c.polls.map(sanitizeReq),
    final: sanitizeReq(c.final),
    reasons: c.reasons,
  };
}

function sanitizeReq(r: { url: string; method: string; bodyText?: string; responseContentType?: string }): SanitizedReq {
  let host = '', path = '', queryKeys: string[] | undefined;
  try {
    const u = new URL(r.url);
    host = u.host;
    path = u.pathname;
    const keys = Array.from(u.searchParams.keys());
    if (keys.length > 0) queryKeys = keys;
  } catch {
    // unparseable — leave host/path empty
  }
  let bodyKeys: string[] | undefined;
  if (r.bodyText) {
    try {
      const body = JSON.parse(r.bodyText);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        bodyKeys = Object.keys(body);
      }
    } catch {
      // non-JSON body — skip
    }
  }
  return { host, path, method: r.method, contentType: r.responseContentType, bodyKeys, queryKeys };
}

async function readThrottle(): Promise<Record<string, number>> {
  const out = await chrome.storage.local.get(FAILURE_THROTTLE_KEY);
  return (out[FAILURE_THROTTLE_KEY] as Record<string, number>) ?? {};
}

async function writeThrottle(t: Record<string, number>): Promise<void> {
  await chrome.storage.local.set({ [FAILURE_THROTTLE_KEY]: t });
}

async function readReported(): Promise<ReportedDomains> {
  const out = await chrome.storage.local.get(REPORTED_DOMAINS_KEY);
  const r = out[REPORTED_DOMAINS_KEY] as Partial<ReportedDomains> | undefined;
  return { notified: r?.notified ?? [] };
}

async function writeReported(r: ReportedDomains): Promise<void> {
  await chrome.storage.local.set({ [REPORTED_DOMAINS_KEY]: r });
}
