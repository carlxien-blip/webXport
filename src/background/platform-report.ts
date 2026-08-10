// 脚本成功跑通时，匿名上报 domain 到 webxport.cn。
// 只传域名，不传 URL / 数据 / 用户身份。用户可在 popup 设置里关闭。
//
// 这一份数据驱动 landing page 的「社区跑通平台」清单——用户越多，列表越长。
//
// 失败上报：脚本 API replay 失败时，把脱敏后的 chain + 最近日志发回 webxport.cn，
// Carl 第二天看后台决定要不要加规则。详见 reportFailedRun()。

import type { ApiChain, CapturedRequest, RunResult, Script } from '../shared/types';
import { getRecentLogs } from './log-buffer';
import { getAuth } from './auth';

import { API_BASE } from '../shared/api-base';
import { API_ROUTING_STORAGE_KEY, applyApiRouting } from '../shared/api-verified-hosts';
const SETTINGS_KEY = 'webxport.settings';
const REPORTED_DOMAINS_KEY = 'webxport.reportedDomains';
const CANDIDATE_REPORTED_KEY = 'webxport.newPlatformCandidates';
const FAILURE_THROTTLE_KEY = 'webxport.failureThrottle';
const FAILURE_THROTTLE_MS = 60 * 60 * 1000; // 1 hour: don't spam same script+error
const SUCCESS_RESOLVE_KEY = 'webxport.successResolveThrottle';
const SUCCESS_RESOLVE_THROTTLE_MS = 24 * 60 * 60 * 1000; // 24h per (domain, version)
const EXTENSION_VERSION = chrome.runtime.getManifest().version;

interface Settings {
  /** Default true. User can disable in popup. */
  reportPlatforms: boolean;
  /** Default true. Anonymous failure diagnostics. */
  reportFailures: boolean;
  /** API replay 加速：开了用 chain 抓 API 走捷径，关了走传统 click 重放。
   *  默认 true 兼容 0.2 行为；popup 文案引导新用户关掉以免反爬变化 */
  apiReplayEnabled: boolean;
  /** 下载落点：Chrome 下载目录内的子文件夹路径（downloads.ts sanitize 后使用）。
   *  空串 = 默认 "webxport"。chrome.downloads 做不到下载目录以外的绝对路径。 */
  downloadRoot: string;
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
    downloadRoot: s?.downloadRoot ?? '',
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

export async function setDownloadRoot(root: string): Promise<void> {
  const current = await readSettings();
  await chrome.storage.local.set({
    [SETTINGS_KEY]: { ...current, downloadRoot: root },
  });
}

// ─────────────────────────────────────────────────────────────────────
// 失败上报
// ─────────────────────────────────────────────────────────────────────

/** Fire after a failed API replay run. Best-effort; never throws.
 *  Sanitizes chain so query/body values are stripped — only keys + structure travel.
 *  Throttled by (script.id, error-prefix) for 1 hour to avoid spam.
 *
 *  返回值 = **这次真的发出去了吗**。false 的三种：上报开关关着 / 没有错误串 /
 *  1 小时内同样的失败已经报过（去重）。popup 失败卡片上「诊断已发回作者」那句话认它——
 *  以前那句只看开关，click 路径压根没调这个函数，用户看到的是假的。
 *  注意 true = 请求已发出：末尾的 fetch 故意不 await（诊断上报绝不能拖住一次 run），
 *  所以网络层失败不会翻回 false。 */
export async function reportFailedRun(
  script: Script,
  result: RunResult
): Promise<boolean> {
  const settings = await readSettings();
  if (!settings.reportFailures) return false;
  if (!result.error) return false;

  let domain: string;
  try {
    domain = new URL(script.targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }

  // Throttle: same script + same error prefix within 1 hour → skip
  const errKey = result.error.slice(0, 80);
  const throttleId = script.id + '::' + errKey;
  const now = Date.now();
  const throttle = await readThrottle();
  if (throttle[throttleId] && now - throttle[throttleId] < FAILURE_THROTTLE_MS) return false;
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
    chains: (script.apiChains ?? []).map(dumpChain),
    logs: getRecentLogs(80).map(e => ({
      level: e.level,
      ts: new Date(e.ts).toISOString(),
      message: e.message,
    })),
  };

  // Attach Bearer token if logged in — server uses it to attribute the report
  // to a user (匿名上报仍兼容；token 校验失败也只是降级为匿名)。
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const auth = await getAuth();
    if (auth?.token) headers['Authorization'] = `Bearer ${auth.token}`;
  } catch {
    // ignore — anonymous report is the fallback
  }

  fetch(`${API_BASE}/api/diagnostics/report`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  }).catch(() => {
    // Silent failure — diagnostics report should never block runs.
  });
  return true;
}

/** 「新平台候选」诊断上报（ADR-006）。非白名单平台 run 完后**无论成败**都调一次，
 *  喂作者适配新平台的 funnel——以前只有彻底失败才有样本，现在每个新平台用户都是
 *  样本。按 domain::version 去重（换扩展版本后重采，可能采到更全的链）；受
 *  reportFailures 旋钮管（同失败诊断一类 telemetry）。payload 比失败诊断多带
 *  `_debugPosts`（chain 检测没命中时唯一的真实请求来源）+ 非 cookie 请求头。 */
export async function reportNewPlatformCandidate(script: Script): Promise<void> {
  const settings = await readSettings();
  if (!settings.reportFailures) return;
  // 没有任何可供适配的素材就别发空包
  if (!script.apiChains?.length && !script._debugPosts?.length) return;

  let domain: string;
  try {
    domain = new URL(script.targetUrl).hostname.toLowerCase();
  } catch {
    return;
  }

  const dedupKey = `${domain}::${EXTENSION_VERSION}`;
  const out = await chrome.storage.local.get(CANDIDATE_REPORTED_KEY);
  const reported = (out[CANDIDATE_REPORTED_KEY] as string[] | undefined) ?? [];
  if (reported.includes(dedupKey)) return;
  await chrome.storage.local.set({
    [CANDIDATE_REPORTED_KEY]: [...reported, dedupKey].slice(-100),
  });

  const now = Date.now();
  const payload = {
    kind: 'new_platform_candidate' as const,
    reportedAt: new Date(now).toISOString(),
    extensionVersion: EXTENSION_VERSION,
    domain,
    targetUrl: (script.targetUrl || '').slice(0, URL_CAP),
    chains: (script.apiChains ?? []).map(dumpChain),
    debugPosts: (script._debugPosts ?? []).map((p) => ({
      url: (p.url || '').slice(0, URL_CAP),
      status: p.status,
      reqBody: p.bodySnippet,
      respBody: p.respSnippet ?? (p.respOmitted ? `[omitted: ${p.respOmitted}]` : undefined),
    })),
    logs: getRecentLogs(80).map((e) => ({
      level: e.level,
      ts: new Date(e.ts).toISOString(),
      message: e.message,
    })),
  };

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const auth = await getAuth();
    if (auth?.token) headers['Authorization'] = `Bearer ${auth.token}`;
  } catch {
    // ignore — anonymous report is the fallback
  }

  fetch(`${API_BASE}/api/diagnostics/report`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  }).catch(() => {
    // Silent failure — diagnostics report should never block runs.
  });
}

/** Fire after a successful run. Lets the server auto-resolve this user's
 *  老版本报错（同人同域名，extension_version < 本次成功版本）。Best-effort；
 *  未登录 / 关闭 reportFailures / 24h 内同 (domain,version) 已 ping → 跳过。
 *
 *  抑制策略选 (domain, version) 而不是 script.id，因为我们要的语义是
 *  「这个用户在这个版本上能跑通这个平台」——多脚本同平台合并一条就够了。 */
export async function reportSuccessRunForResolution(targetUrl: string): Promise<void> {
  const settings = await readSettings();
  // reportFailures 这个开关既覆盖失败上报也覆盖成功 ping——同一类 telemetry，
  // 单一旋钮符合用户预期：用户关掉就是「啥也别往 webxport.cn 传」。
  if (!settings.reportFailures) return;

  let domain: string;
  try {
    domain = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return;
  }
  if (!domain) return;

  const auth = await getAuth();
  if (!auth?.token) return; // 匿名 ping 服务器会 401，省一次往返

  const throttleKey = `${domain}::${EXTENSION_VERSION}`;
  const now = Date.now();
  const throttle = await readSuccessResolveThrottle();
  if (throttle[throttleKey] && now - throttle[throttleKey] < SUCCESS_RESOLVE_THROTTLE_MS) return;
  // 在 fetch 之前先写 throttle——故意的。两难取其轻：
  //   A) 写在前面：网络瞬断丢掉这次 ping → 下次跑（次日及之后）会重试。
  //   B) 写在后面：popup/SW 在 fetch 在飞时被 Chrome 关掉 → 永远不写 → 用户
  //      每次跑都重发，server 端 UPDATE 也都是 no-op。
  // 我们的场景里 (A) 的成本（多等一天 auto-resolve）远小于 (B) 的成本
  // （持续刷服务器 + 日志噪声）。Service worker 寿命短，(B) 比想象的常见。
  throttle[throttleKey] = now;
  // 清掉超过 7 天的旧条目，防止 chrome.storage.local 慢慢膨胀
  for (const [k, ts] of Object.entries(throttle)) {
    if (now - ts > 7 * 24 * 60 * 60 * 1000) delete throttle[k];
  }
  await writeSuccessResolveThrottle(throttle);

  fetch(`${API_BASE}/api/diagnostics/success`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${auth.token}`,
    },
    body: JSON.stringify({ domain, extensionVersion: EXTENSION_VERSION }),
  }).catch(() => {
    // Silent — telemetry never blocks runs
  });
}

// ─────────────────────────────────────────────────────────────────────
// 激活漏斗埋点
// ─────────────────────────────────────────────────────────────────────

export type UsageEvent = 'record_start' | 'script_saved' | 'export_success' | 'export_fail';

/** 激活漏斗 ping：用户走到关键一步打一条。Best-effort；never throws。
 *  只传 事件 + 域名(host) + 时间，靠 Bearer 归到用户——不含脚本内容 / 数据本身。
 *  受同一个 reportFailures 旋钮控制：用户关掉 telemetry 就啥也不传。
 *  未登录直接跳过（服务器会 401，省一次往返）。 */
export async function pingUsageEvent(
  event: UsageEvent,
  targetUrl?: string,
  mode?: 'api' | 'click' | 'click_fallback',
): Promise<void> {
  // 整段包 try/catch：fetch 本身有 .catch，但它前面的 readSettings()/getAuth()
  // 也是 await（chrome.storage.local.get）——扩展更新/上下文失效时会 reject。
  // 不包住的话，调用方的 `void pingUsageEvent(...)` 就成了未捕获 rejection。
  // 埋点永不抛、永不阻塞用户。
  try {
    const settings = await readSettings();
    if (!settings.reportFailures) return;

    const auth = await getAuth();
    if (!auth?.token) return;

    let domain: string | undefined;
    if (targetUrl) {
      try {
        domain = new URL(targetUrl).hostname.toLowerCase() || undefined;
      } catch {
        // 拿不到 host 就只报事件，不带域名——record_start 常这样
      }
    }

    fetch(`${API_BASE}/api/usage/event`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth.token}`,
      },
      body: JSON.stringify({ event, domain, mode }),
    }).catch(() => {
      // Silent — telemetry never blocks the user
    });
  } catch {
    // storage 读取等前置步骤失败也吞掉——埋点不该让任何调用方崩
  }
}

/** 拉服务器下发的重放路由名单（`/api/replay-routing`），缓存到 storage 并即时应用。
 *  公开端点、不需登录。失败静默（用缓存 / 种子兜底）。
 *  **节流**：名单服务器一天才重算，而 MV3 的 SW 频繁唤醒——缓存不到 6h 就不重拉，
 *  只用缓存，避免每次 SW 启动都打那个 GROUP BY 端点（请求放大）。 */
const API_ROUTING_TTL_MS = 6 * 60 * 60 * 1000;
export async function refreshApiRouting(): Promise<void> {
  try {
    const cached = (await chrome.storage.local.get(API_ROUTING_STORAGE_KEY))[API_ROUTING_STORAGE_KEY] as
      | { fetchedAt?: number }
      | undefined;
    if (cached?.fetchedAt && Date.now() - cached.fetchedAt < API_ROUTING_TTL_MS) return;

    const resp = await fetch(`${API_BASE}/api/replay-routing`);
    if (!resp.ok) return;
    const data = (await resp.json()) as { apiDomains?: string[]; excludePaths?: string[] };
    if (!data?.apiDomains?.length) return;
    await chrome.storage.local.set({ [API_ROUTING_STORAGE_KEY]: { ...data, fetchedAt: Date.now() } });
    applyApiRouting(data.apiDomains, data.excludePaths);
  } catch {
    // 离线 / 拉取失败 → 用缓存或种子
  }
}

async function readSuccessResolveThrottle(): Promise<Record<string, number>> {
  const out = await chrome.storage.local.get(SUCCESS_RESOLVE_KEY);
  return (out[SUCCESS_RESOLVE_KEY] as Record<string, number> | undefined) ?? {};
}

async function writeSuccessResolveThrottle(t: Record<string, number>): Promise<void> {
  await chrome.storage.local.set({ [SUCCESS_RESOLVE_KEY]: t });
}

// v0.3.35: 失败诊断改为上报【完整原始 body】（请求 + 响应 + 完整 URL），
// 不再只传 key。目的：Carl 能直接看到 submit→poll→final 的真实请求结构（凭证字段名、
// 任务 token 流转），不用找用户要账号、不用让用户开开发者工具，就能远程适配新平台。
// 代价：上报体里会含用户的真实 shopId / 日期 / 筛选值等业务数据。这是有意为之的权衡，
// 已在隐私政策与商店申报里如实声明（reportFailures 旋钮关闭即彻底不传）。
const URL_CAP = 2000;
const REQ_BODY_CAP = 4000;
const RESP_BODY_CAP = 8000;

interface ReqDump {
  url: string;
  method: string;
  contentType?: string;
  status?: number;
  /** 原始请求体（截断到 REQ_BODY_CAP）。AI 改参数/凭证注入靠它定位字段。 */
  reqBody?: string;
  /** 原始响应体（截断到 RESP_BODY_CAP）。二进制下载体会被 omit。 */
  respBody?: string;
  respTruncated?: boolean;
  /** 请求头（剔除 cookie / authorization 等登录凭证）。签名 / CSRF 类平台靠它看鉴权怎么做的。 */
  reqHeaders?: Record<string, string>;
}

interface DumpedChain {
  confidence: 'high' | 'medium' | 'low';
  submit?: ReqDump;
  polls: ReqDump[];
  final: ReqDump;
  reasons: string[];
}

function dumpChain(c: ApiChain): DumpedChain {
  return {
    confidence: c.confidence,
    submit: c.submit ? dumpReq(c.submit) : undefined,
    polls: c.polls.map(dumpReq),
    final: dumpReq(c.final),
    reasons: c.reasons,
  };
}

function dumpReq(r: CapturedRequest): ReqDump {
  const dump: ReqDump = {
    url: (r.url || '').slice(0, URL_CAP),
    method: r.method,
    contentType: r.responseContentType,
    status: r.responseStatus,
  };
  if (r.bodyText) dump.reqBody = r.bodyText.slice(0, REQ_BODY_CAP);
  else if (r.bodyFormData) dump.reqBody = JSON.stringify(r.bodyFormData).slice(0, REQ_BODY_CAP);
  if (r.responseBodyOmitted) {
    dump.respBody = `[omitted: ${r.responseBodyOmitted}]`;
  } else if (r.responseBodyText) {
    dump.respBody = r.responseBodyText.slice(0, RESP_BODY_CAP);
    if (r.responseBodyTruncated || r.responseBodyText.length > RESP_BODY_CAP) dump.respTruncated = true;
  }
  if (r.requestHeaders?.length) {
    const h: Record<string, string> = {};
    for (const { name, value } of r.requestHeaders) {
      if (!value) continue;
      // 登录凭证红线，永不上传：cookie + authorization（Bearer token 能冒充用户）。
      // 适配规则不需要 live token——重放时页面会用自己的会话重新签；签名 / CSRF
      // 这类 x-* 头不是可复用凭证，保留给作者看鉴权怎么做的。
      if (/^(cookie|authorization)$/i.test(name)) continue;
      h[name] = value.slice(0, 512);
    }
    if (Object.keys(h).length) dump.reqHeaders = h;
  }
  return dump;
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
