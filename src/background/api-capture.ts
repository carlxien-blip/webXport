// 录制期间挂 chrome.webRequest 监听器，抓当前 tab 的 outgoing 请求 + 响应元数据。
// 录制停止时按 chrome.downloads.onCreated 事件锚点，回推每个下载的 API 调用链路。
//
// Phase 1c：持久化前的最后一站。类型已搬到 shared/types.ts 供 popup 使用。

import type { CapturedRequest, ApiChain } from '../shared/types';
import { getRules } from '../shared/rules';

console.log('[api-capture] module loaded — v0.2 phase 1c');

export type { CapturedRequest, ApiChain };

/** key = tabId */
const capturedByTab = new Map<number, Map<string, CapturedRequest>>();
const downloadsByTab = new Map<number, Array<{ id: number; filename: string; url: string; at: number }>>();
let listenersInstalled = false;

/** rootTabId → set of child tabIds spawned by this session.
 *  亚马逊 / 京东 / Shopee 这种「点导出 → 弹新 tab 下载」的平台需要追踪子 tab，
 *  否则子 tab 里发的 main_frame 请求 / XHR 全部漏掉，最终 chain 缺最后一截。 */
const childTabsOfRoot = new Map<number, Set<number>>();
/** 反向查询：tabId 是不是某个 session 的 child（用于决定要不要收它的 main_frame）。 */
const childTabIds = new Set<number>();

export function startCapture(tabId: number): void {
  ensureListeners();
  capturedByTab.set(tabId, new Map());
  downloadsByTab.set(tabId, []);
  console.log('[api-capture] start tab=', tabId);
}

/** 录制中 session 派生出新 tab 时（用户点导出 → window.open(downloadUrl)），
 *  把新 tab 也并入捕获。background 在 chrome.tabs.onCreated 里判断 opener
 *  在录制中就调这个。 */
export function addChildTab(rootTabId: number, childTabId: number): void {
  if (!capturedByTab.has(rootTabId)) return; // root 没在录制
  if (childTabIds.has(childTabId)) return; // 防重复加
  let children = childTabsOfRoot.get(rootTabId);
  if (!children) {
    children = new Set();
    childTabsOfRoot.set(rootTabId, children);
  }
  children.add(childTabId);
  childTabIds.add(childTabId);
  capturedByTab.set(childTabId, new Map());
  downloadsByTab.set(childTabId, []);
  console.log('[api-capture] add child tab=', childTabId, 'of root=', rootTabId);
}

/** 录制开始时 root tab 还没 child，但用户切到 Shopee 一段时间后才点导出弹新 tab。
 *  background 用这个查 root 的录制状态。 */
export function isRecordingRoot(tabId: number): boolean {
  return capturedByTab.has(tabId) && !childTabIds.has(tabId);
}

/** 给定任意 tabId（root 或 child），返回它所属录制会话的 root tabId。
 *  不在任何会话里 → null。recorder 在 child tab 用这个查"我是不是在录制中"。 */
export function getRootTabForChild(tabId: number): number | null {
  if (capturedByTab.has(tabId) && !childTabIds.has(tabId)) return tabId; // 本身就是 root
  for (const [root, children] of childTabsOfRoot) {
    if (children.has(tabId)) return root;
  }
  return null;
}

export function stopCapture(tabId: number): { requests: CapturedRequest[]; chains: ApiChain[] } {
  const buf = capturedByTab.get(tabId);
  const downloads = downloadsByTab.get(tabId) ?? [];
  capturedByTab.delete(tabId);
  downloadsByTab.delete(tabId);

  if (!buf) return { requests: [], chains: [] };

  // 合并所有 child tab 抓到的请求和下载——它们属于同一个录制会话
  const children = childTabsOfRoot.get(tabId) ?? new Set<number>();
  childTabsOfRoot.delete(tabId);
  const allReqs: CapturedRequest[] = Array.from(buf.values());
  const allDownloads = [...downloads];
  for (const child of children) {
    const cBuf = capturedByTab.get(child);
    if (cBuf) allReqs.push(...cBuf.values());
    const cDownloads = downloadsByTab.get(child);
    if (cDownloads) allDownloads.push(...cDownloads);
    capturedByTab.delete(child);
    downloadsByTab.delete(child);
    childTabIds.delete(child);
  }
  // 下载事件按 id 去重——onDownloadCreated 会向所有 active tab 的 list 推送
  const seenDl = new Set<number>();
  const dedupedDownloads = allDownloads.filter(d => {
    if (seenDl.has(d.id)) return false;
    seenDl.add(d.id);
    return true;
  });
  console.log(
    '[api-capture] merged child tabs:', children.size,
    'root reqs=', buf.size,
    'child reqs=', allReqs.length - buf.size,
    'downloads (after dedup)=', dedupedDownloads.length,
  );

  const requests = allReqs.sort((a, b) => a.startedAt - b.startedAt);
  const interesting = requests.filter(isInteresting);

  console.log(
    '[api-capture] stop tab=', tabId,
    'total=', requests.length,
    'noise=', requests.length - interesting.length,
    'interesting=', interesting.length,
    'downloads=', dedupedDownloads.length
  );

  // DEBUG: dump every interesting request so we can see what classifier had to work with
  console.log('[api-capture][debug] interesting requests dump:');
  for (const r of interesting) {
    console.log('  ', r.method, r.responseStatus, (r.responseContentType ?? '?').slice(0, 30), r.url.slice(0, 120));
  }

  // 对每个下载事件，回推链路
  const rules = getRules();
  const chains: ApiChain[] = [];
  for (const d of dedupedDownloads) {
    const windowReqs = interesting.filter(r => r.startedAt <= d.at && r.startedAt > d.at - rules.raw.chainWindowMs);
    const chain = detectChain(d, windowReqs);
    if (chain) chains.push(chain);
  }

  // 漂亮地打印
  logChains(chains);

  // 诊断：所有 POST URL + body 预览，方便看 submit 长什么样
  const posts = interesting.filter(r => r.method === 'POST');
  if (posts.length > 0) {
    console.log(`[api-capture] ${posts.length} POST(s) seen in this session:`);
    for (const p of posts) {
      const body = p.bodyText?.slice(0, 200) ?? '';
      console.log(`  POST ${p.responseStatus ?? '?'} ${shortUrl(p.url)}${body ? '  body=' + body : ''}`);
    }
  }

  return { requests, chains };
}

export function isCapturing(tabId: number): boolean {
  return capturedByTab.has(tabId);
}

/** MAIN-world fetch-interceptor 抛上来的响应体匹配回对应的 CapturedRequest。
 *  没有 requestId（MAIN 拿不到 webRequest 的内部 id），按 (method + url) +
 *  startedAt 最近邻匹配。容差 5s 处理两边 Date.now() 漂移。 */
export function attachResponseBody(
  tabId: number,
  payload: {
    url: string;
    method: string;
    startedAt: number;
    status: number;
    bodyText?: string;
    bodyTruncated?: boolean;
    bodyOmitted?: 'binary' | 'too-large' | 'error';
  }
): void {
  const buf = capturedByTab.get(tabId);
  if (!buf) return; // not recording this tab

  const MATCH_WINDOW_MS = 5000;
  let best: CapturedRequest | null = null;
  let bestDelta = Infinity;
  for (const r of buf.values()) {
    if (r.method !== payload.method) continue;
    if (r.url !== payload.url) continue;
    const delta = Math.abs(r.startedAt - payload.startedAt);
    if (delta > MATCH_WINDOW_MS) continue;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = r;
    }
  }
  if (!best) return; // 匹配不上——可能是录制开始前的请求、或被 noise 过滤了
  if (payload.bodyText !== undefined) {
    best.responseBodyText = payload.bodyText;
    if (payload.bodyTruncated) best.responseBodyTruncated = true;
  } else if (payload.bodyOmitted) {
    best.responseBodyOmitted = payload.bodyOmitted;
  }
}

// ─────────────────────────────────────────────────────────────────────
// 监听器
// ─────────────────────────────────────────────────────────────────────

function ensureListeners(): void {
  if (listenersInstalled) return;
  listenersInstalled = true;

  chrome.webRequest.onBeforeRequest.addListener(onBeforeRequest, { urls: ['<all_urls>'] }, ['requestBody']);
  chrome.webRequest.onBeforeSendHeaders.addListener(onBeforeSendHeaders, { urls: ['<all_urls>'] }, ['requestHeaders']);
  chrome.webRequest.onResponseStarted.addListener(onResponseStarted, { urls: ['<all_urls>'] }, ['responseHeaders']);
  chrome.downloads.onCreated.addListener(onDownloadCreated);
  chrome.downloads.onChanged.addListener(onDownloadChanged);
  console.log('[api-capture] listeners installed');
}

function onBeforeRequest(details: chrome.webRequest.WebRequestBodyDetails): void {
  const buf = capturedByTab.get(details.tabId);
  if (!buf) return;
  // Child tab 的 main_frame 请求要收（亚马逊/京东/Shopee 弹新 tab 直接下载的场景）；
  // root tab 的 main_frame 是用户正常导航，跳过。
  const isChild = childTabIds.has(details.tabId);
  if (!isMaybeRelevantType(details.type, isChild)) return;
  if (isNoise(details.url)) return; // 早过滤，省内存

  const req: CapturedRequest = {
    requestId: details.requestId,
    url: details.url,
    method: details.method,
    type: details.type,
    startedAt: Date.now(),
  };

  if (details.requestBody) {
    if (details.requestBody.raw) {
      try {
        const decoder = new TextDecoder('utf-8');
        req.bodyText = details.requestBody.raw
          .map(chunk => (chunk.bytes ? decoder.decode(chunk.bytes) : ''))
          .join('');
      } catch {
        // binary body, skip
      }
    }
    if (details.requestBody.formData) {
      req.bodyFormData = details.requestBody.formData;
    }
  }

  buf.set(details.requestId, req);
}

function onBeforeSendHeaders(details: chrome.webRequest.WebRequestHeadersDetails): void {
  const buf = capturedByTab.get(details.tabId);
  if (!buf) return;
  const req = buf.get(details.requestId);
  if (req && details.requestHeaders) {
    req.requestHeaders = details.requestHeaders;
  }
}

function onResponseStarted(details: chrome.webRequest.WebResponseCacheDetails): void {
  const buf = capturedByTab.get(details.tabId);
  if (!buf) return;
  const req = buf.get(details.requestId);
  if (!req) return;

  req.responseStatus = details.statusCode;
  if (details.responseHeaders) {
    const ct = details.responseHeaders.find(h => h.name.toLowerCase() === 'content-type')?.value;
    const cl = details.responseHeaders.find(h => h.name.toLowerCase() === 'content-length')?.value;
    if (ct) req.responseContentType = ct;
    if (cl) req.responseContentLength = parseInt(cl, 10);
  }
}

function onDownloadCreated(item: chrome.downloads.DownloadItem): void {
  for (const [, list] of downloadsByTab) {
    list.push({
      id: item.id,
      filename: basenameOf(item.filename) || '?',
      url: item.url || '',
      at: Date.now(),
    });
  }
}

function onDownloadChanged(delta: chrome.downloads.DownloadDelta): void {
  if (!delta.filename?.current) return;
  const base = basenameOf(delta.filename.current);
  if (!base) return;
  for (const [, list] of downloadsByTab) {
    const d = list.find(x => x.id === delta.id);
    if (d) d.filename = base;
  }
}

function basenameOf(path: string | undefined): string {
  if (!path) return '';
  const last = path.split(/[/\\]/).pop();
  return last ?? '';
}

// ─────────────────────────────────────────────────────────────────────
// 噪音过滤
// ─────────────────────────────────────────────────────────────────────

/** 早期硬剔：这些域名/路径完全不进 buffer */
function isNoise(url: string): boolean {
  const rules = getRules();
  for (const re of rules.patterns.noiseUrls) if (re.test(url)) return true;
  try {
    const u = new URL(url);
    for (const re of rules.patterns.noiseDomains) if (re.test(u.hostname)) return true;
    for (const re of rules.patterns.noisePaths) if (re.test(u.pathname)) return true;
  } catch {
    // bad URL, treat as noise
    return true;
  }
  return false;
}

/** 内容类型 + 噪音过滤的综合判断 */
function isInteresting(r: CapturedRequest): boolean {
  if (!r.responseStatus) return false; // 没收到响应不算
  if (isNoise(r.url)) return false;

  const ct = (r.responseContentType ?? '').toLowerCase();
  if (!ct) return true;
  if (ct.startsWith('text/html')) return false;
  if (ct.startsWith('text/css')) return false;
  if (ct.includes('javascript')) return false;
  if (ct.startsWith('image/')) return false;
  if (ct.startsWith('font/')) return false;
  if (ct.startsWith('audio/')) return false;
  if (ct.startsWith('video/')) return false;
  return true;
}

function isMaybeRelevantType(t: chrome.webRequest.ResourceType, allowMainFrame: boolean): boolean {
  if (t === 'xmlhttprequest' || t === 'other') return true;
  if (allowMainFrame && t === 'main_frame') return true;
  return false;
}

// 噪声黑名单（域名/路径/URL）现已外置到 src/shared/rules.ts。

// ─────────────────────────────────────────────────────────────────────
// 链路推断
// ─────────────────────────────────────────────────────────────────────

// submit / poll / final / binary CT / final URL hint 模式已外置到 src/shared/rules.ts。

/** Exported for regression tests (test/regression.test.ts) — production callers go via stopCapture(). */
export function detectChain(
  download: { id: number; filename: string; url: string; at: number },
  reqs: CapturedRequest[]
): ApiChain | null {
  if (reqs.length === 0 && !download.url) return null;

  // 1. 找 final：最后一个看着像 binary download 的请求；找不到就用 chrome.downloads URL 合成
  //    (跨域 OSS / S3 下载常常 webRequest 拿不到完整 response header → isLikelyFinal 漏识)
  const finals = reqs.filter(isLikelyFinal);
  const reasons: string[] = [];
  let final: CapturedRequest;
  if (finals.length > 0) {
    final = finals[finals.length - 1];
    reasons.push(`final: ${final.method} ${shortUrl(final.url)} [${final.responseContentType ?? '?'}]`);
  } else if (download.url) {
    final = {
      requestId: 'synthesized-from-download',
      url: download.url,
      method: 'GET',
      type: 'other',
      startedAt: download.at,
      responseStatus: 200,
    };
    reasons.push(`final (synthesized from chrome.downloads URL): GET ${shortUrl(download.url)}`);
  } else {
    console.warn(
      '[api-capture] download #' + download.id + ' (' + download.filename + ')',
      '— no plausible final request and no download URL'
    );
    return null;
  }

  const rules = getRules();

  // 2a. URL-retrieval POSTs（拼多多 task/getUrl 这种"用 jobId 换签名下载 URL"的中间步）。
  //     它们既不是真 submit（任务已经被前面 task/add 创建过了），也不是 GET poll，
  //     单独识别——detection 时塞进 polls，submit 候选里排除掉，避免它顶掉真 submit。
  const urlRetrievalPosts = reqs
    .filter(r => r.requestId !== final.requestId)
    .filter(r => r.startedAt < final.startedAt)
    .filter(r => r.method === 'POST')
    .filter(r => rules.patterns.urlRetrievalUrl.some(p => p.test(r.url)));
  const urlRetrievalSet = new Set(urlRetrievalPosts.map(r => r.requestId));

  // 2b. 找 polls：final 之前的 GET，URL 含 task_id 或 status/detail pattern (strict)
  let polls = reqs
    .filter(r => r.requestId !== final.requestId)
    .filter(r => r.startedAt < final.startedAt)
    .filter(r => r.method === 'GET')
    .filter(r => rules.patterns.pollUrl.some(p => p.test(r.url)))
    .sort((a, b) => a.startedAt - b.startedAt);

  // 合并 url-retrieval POSTs 进 polls（保持时间顺序）
  if (urlRetrievalPosts.length > 0) {
    polls = [...polls, ...urlRetrievalPosts].sort((a, b) => a.startedAt - b.startedAt);
    reasons.push(`polls: 含 ${urlRetrievalPosts.length} 个 URL-retrieval POST (${urlRetrievalPosts.map(r => shortUrl(r.url)).join(',')})`);
  } else if (polls.length > 0) {
    reasons.push(`polls: ${polls.length} GET(s) matching task_id/status pattern`);
  }

  // 3. 找 submit：在最早的 poll（或 final）之前的 POST，URL 含 submit/start/create
  //    URL-retrieval POSTs 已经分类掉了，从 submit 候选中排除避免顶掉真 submit
  const submitDeadline = polls.length > 0 ? polls[0].startedAt : final.startedAt;
  let submit = reqs
    .filter(r => r.requestId !== final.requestId)
    .filter(r => !urlRetrievalSet.has(r.requestId))
    .filter(r => r.startedAt < submitDeadline)
    .filter(r => r.method === 'POST')
    .filter(r => rules.patterns.submitUrl.some(p => p.test(r.url)))
    .sort((a, b) => b.startedAt - a.startedAt)[0];

  if (submit) {
    reasons.push(`submit: POST ${shortUrl(submit.url)}`);
  }

  // 3b. submit 关键词没匹中但已有 poll：取 earliest poll 之前、同 host 的最后一个 POST。
  //     覆盖巨量千川这种平台——submit endpoint 叫 statQuery/dataAnalysis，不含
  //     submit/create/export 关键词。Poll URL 仍然走标准 download_id 检测。
  if (!submit && polls.length > 0) {
    let pollHost: string;
    try {
      pollHost = new URL(polls[0].url).host;
    } catch {
      pollHost = '';
    }
    if (pollHost) {
      submit = reqs
        .filter(r => r.requestId !== final.requestId)
        .filter(r => r.startedAt < polls[0].startedAt)
        .filter(r => r.method === 'POST')
        .filter(r => {
          try { return new URL(r.url).host === pollHost; } catch { return false; }
        })
        .sort((a, b) => b.startedAt - a.startedAt)[0];
      if (submit) {
        reasons.push(`submit: POST ${shortUrl(submit.url)} (no keyword, latest POST before poll on same host)`);
      }
    }
  }

  // 2b. 如果 strict 没 polls，但有 submit：用宽容启发——同目录 + 同 host 的 GET 当作候选
  //     覆盖"list-style" poll 模式（生意参谋: /fetchData/createReport.json submit →
  //     /fetchData/listReport.json poll，response 是任务列表，我们 replay 时按 task_id 找）
  if (polls.length === 0 && submit) {
    polls = lenientPollCandidates(reqs, submit, final);
    if (polls.length > 0) {
      reasons.push(`polls: ${polls.length} GET(s) on submit-sibling path (lenient)`);
    }
  }

  // 4. 信心评分
  let confidence: 'high' | 'medium' | 'low';
  if (submit && polls.length > 0) confidence = 'high'; // 完整三段
  else if (!submit && polls.length === 0) confidence = 'medium'; // 单步直返
  else if (polls.length > 0 && !submit) confidence = 'medium'; // 有 poll 没识别 submit
  else confidence = 'low';

  return {
    downloadId: download.id,
    downloadFilename: download.filename,
    submit,
    polls,
    final,
    confidence,
    reasons,
  };
}

/** 宽容 poll 检测：submit 与 final 之间，同 host + 同目录 + JSON 响应的 GET。
 *  用于"list-style"轮询模式：submit /xxx/create → poll /xxx/list → 列表里按 task_id 找。
 *  本身没法判定哪些是必要的、哪些是噪音，由 replay 阶段轮询时尝试解析。 */
function lenientPollCandidates(
  reqs: CapturedRequest[],
  submit: CapturedRequest,
  final: CapturedRequest
): CapturedRequest[] {
  let submitHost: string;
  try {
    submitHost = new URL(submit.url).host;
  } catch {
    return [];
  }

  return reqs
    .filter(r => r.requestId !== final.requestId && r.requestId !== submit.requestId)
    .filter(r => r.startedAt >= submit.startedAt && r.startedAt <= final.startedAt)
    .filter(r => {
      const ct = (r.responseContentType ?? '').toLowerCase();
      // Allow JSON or unknown CT; reject obvious non-JSON (html/css/etc)
      if (!ct) return true;
      if (ct.includes('json')) return true;
      return false;
    })
    .filter(r => {
      try {
        const u = new URL(r.url);
        return sameRootDomain(u.host, submitHost);
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** alimama 系把 createDownloadTask 放在 one.alimama.com，把 getDownloadUrl 放在
 *  bpcommon.alimama.com——同主域不同子域。此函数判同主域（取末尾两段） */
function sameRootDomain(a: string, b: string): boolean {
  const aRoot = a.split('.').slice(-2).join('.');
  const bRoot = b.split('.').slice(-2).join('.');
  return aRoot === bRoot;
}

function isLikelyFinal(r: CapturedRequest): boolean {
  if (r.responseStatus !== 200) return false;
  const ct = (r.responseContentType ?? '').toLowerCase();
  const rules = getRules();
  if (rules.patterns.binaryContentTypes.some(p => p.test(ct))) return true;
  if (rules.patterns.finalUrlHints.some(p => p.test(r.url))) return true;
  return false;
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const qs = u.search.length > 60 ? u.search.slice(0, 60) + '...' : u.search;
    return u.host + u.pathname + qs;
  } catch {
    return url.slice(0, 100);
  }
}

function logChains(chains: ApiChain[]): void {
  if (chains.length === 0) {
    console.log('[api-capture] no chains detected this session');
    return;
  }
  console.log(`[api-capture] detected ${chains.length} export chain(s):`);
  for (const c of chains) {
    console.log(
      `  📦 download #${c.downloadId} "${c.downloadFilename}" — confidence: ${c.confidence}`
    );
    if (c.submit) {
      console.log(`     ① submit: ${c.submit.method} ${shortUrl(c.submit.url)}`);
      const bodyPreview = c.submit.bodyText?.slice(0, 120) || JSON.stringify(c.submit.bodyFormData)?.slice(0, 120);
      if (bodyPreview) console.log(`        body: ${bodyPreview}`);
    }
    for (let i = 0; i < c.polls.length; i++) {
      console.log(`     ${c.polls.length > 1 ? '②.' + (i + 1) : '②'} poll: GET ${shortUrl(c.polls[i].url)}`);
    }
    console.log(`     ③ final: ${c.final.method} ${shortUrl(c.final.url)} [${c.final.responseContentType ?? '?'}]`);
    if (c.reasons.length) console.log(`     reasons: ${c.reasons.join(' | ')}`);
  }
}
