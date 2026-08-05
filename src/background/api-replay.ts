// v0.2 Phase 3 — API 重放路径
//
// 不模拟点击，直接 chrome.scripting.executeScript（ISOLATED world）在 tab 内 fetch，
// 用浏览器现成 session cookie 调用平台导出 API，blob → base64 → 传回 background → 落盘。
//
// 支持两种链路：
//   - 单步：直接 fetch chain.final.url
//   - 多步（千帆模式）：submit → poll(task_id) → 提取 CDN URL → fetch
//
// 入参 chain 在 runner.ts 中已被 applyValuesToChains 注入好参数，本文件只负责发请求。
// 失败语义：返回 { ok: false, error }；调用方（runner）不做 click fallback，直接报错。

import type { ApiChain } from '../shared/types';
import { getRules } from '../shared/rules';
import { BYTEDANCE_SIGN_QUERY_PARAMS, isBytedanceSignedUrl } from '../shared/signing';
// 注意：url-extractor 模块**只用来跑独立单测**（vitest 里 import 没问题）。
// 运行时的 URL 提取逻辑是字面复制进 inTabReplay 体内的——chrome.scripting.executeScript
// 只序列化函数源码，模块 import 不跟着过去（v0.3.6 → 0.3.7 那次回归：minified 名
// `Pt` 在 JD 页面里抛 `Pt is not defined`）。要改提取规则两边必须一起改，
// test/no-cross-context-imports.test.ts 守门防漂移。

/** 这些 host 上的 submit 请求会被页面 JS 动态注入 csrfId / bx-v / 反爬签名 header，
 *  必须用 MAIN world 让页面的 XHR/fetch 拦截器跑起来——ISOLATED world 拦截器不生效，
 *  服务器返 403。命中就切 MAIN。 */
const MAIN_WORLD_HOSTS = [
  /(?:^|\.)alimama\.com$/i,
  /(?:^|\.)tmall\.com$/i,
  /(?:^|\.)taobao\.com$/i,
  // 注：京东商智 szgateway 的 getTaskList 在 MAIN world 里仍返 -407「不安全的请求」——
  // 京东不钩原生 fetch、用私有请求函数签名，MAIN world 也签不上。API 路对京东商智
  // 异步导出走不通，正路是 click replay（见 jd-shop-yesterday）。L2 试验已撤。
];

export interface ApiReplayResult {
  ok: boolean;
  /** 最终下载 URL（绝大多数情况）。由 background 用 chrome.downloads.download() 拉，
   *  绕开 tab 里 fetch 的 CORS（阿里 OSS 等签名 URL 必须走这条）。 */
  url?: string;
  /** base64 文件内容（小红书创作者中心等"sign 在 headers 里的 API GET"必须走这条——
   *  chrome.downloads 不传我们注入的 x-s 头，所以只能 tab 里 fetch 拿 blob 转 base64）。 */
  base64?: string;
  /** 用于推断 chrome.downloads filename 的提示（成功时） */
  suggestedFilename?: string;
  error?: string;
}

/**
 * 在指定 tab 内执行一条 API 链路重放。
 * tab 必须已经 navigate 到目标平台并加载完成。
 */
export async function replayApiChain(
  tabId: number,
  chain: ApiChain,
  opts?: { submitOnly?: boolean }
): Promise<ApiReplayResult> {
  console.log('[api-replay] replayApiChain enter tab=', tabId, 'chain has submit/polls/final:', !!chain.submit, chain.polls.length, !!chain.final, opts?.submitOnly ? '(submitOnly)' : '');

  // 字节系（抖店罗盘 等）走 MAIN world：bdms 在页面里包了 window.fetch，
  // 自动给 URL 加 a_bogus / msToken。我们剥掉录制时的旧值，让 bdms 为
  // 替换过日期的新 URL 重新签。多步链路暂不支持（现实例都是 sync GET）。
  if (!chain.submit && chain.final && isBytedanceSignedUrl(chain.final.url)) {
    console.log('[api-replay] bytedance single-step → MAIN-world fetch via bdms');
    return replayBytedanceMainWorldFetch(tabId, chain);
  }

  // Pass key lists into the in-tab function (which is JSON-serialized and can't
  // access module imports). Regex stay in the BG-side code; key arrays travel.
  const rules = getRules().raw;
  const keyLists = {
    taskIdKeys: rules.taskIdKeys,
    taskIdUrlParamKeys: rules.taskIdUrlParamKeys,
    downloadableUrlKeys: rules.downloadableUrlKeys,
  };

  // ISOLATED 是默认，对绝大多数平台 fetch+credentials 够用。但**阿里系**
  // (alimama / tmall / taobao) 的反爬把 csrfId / bx-v / 等签名通过 XHR
  // 拦截器动态注入——这种拦截器只在 MAIN world 生效。ISOLATED 里 fetch
  // 出去的请求拿不到这些 header，服务器返 403。
  // 列里命中就切 MAIN，让页面自己的拦截器签请求。
  const submitHost = (() => {
    if (!chain.submit?.url) return '';
    try { return new URL(chain.submit.url).host; } catch { return ''; }
  })();
  const needsMainWorld = MAIN_WORLD_HOSTS.some(re => re.test(submitHost));
  const targetWorld: 'MAIN' | 'ISOLATED' = needsMainWorld ? 'MAIN' : 'ISOLATED';

  try {
    console.log(`[api-replay] calling chrome.scripting.executeScript (${targetWorld} world)${needsMainWorld ? ' — host ' + submitHost + ' needs page-context fetch' : ''}...`);
    const injection = await chrome.scripting.executeScript({
      target: { tabId },
      world: targetWorld,
      func: inTabReplay,
      args: [chain, keyLists, !!opts?.submitOnly],
    });
    console.log('[api-replay] executeScript returned, frames:', injection.length);

    if (injection.length === 0) {
      return { ok: false, error: 'executeScript returned 0 frames' };
    }
    const first = injection[0];
    const result = first.result as { url?: string; base64?: string; error?: string; debug?: string[]; submitDone?: boolean } | undefined;
    if (result?.debug?.length) {
      console.log('[api-replay] in-tab debug breadcrumbs:');
      for (const line of result.debug) console.log('   →', line);
    }
    if (!result) return { ok: false, error: 'executeScript returned no result' };
    if (result.error) return { ok: false, error: result.error };
    // submitOnly：建任务成功即返回，不要求 url/base64（京东下载中心流由 runner 接管后续）。
    if (opts?.submitOnly) return { ok: true };
    if (!result.url && !result.base64) return { ok: false, error: 'no url or base64 in result' };

    if (result.url) console.log('[api-replay] got final url:', result.url.slice(0, 120));
    if (result.base64) console.log('[api-replay] got final blob, base64 length=', result.base64.length);
    return {
      ok: true,
      url: result.url,
      base64: result.base64,
      suggestedFilename: chain.downloadFilename || 'export.xlsx',
    };
  } catch (e) {
    return { ok: false, error: 'executeScript threw: ' + (e as Error).message };
  }
}

// ─────────────────────────────────────────────────────────────────────
// 在 tab MAIN world 跑的函数。注意：
//  - 不能引用外部闭包变量
//  - 不能使用 TS 类型（运行时是 JS）
//  - args 通过 JSON 传过来
//  - 返回值结构必须是 plain object（被 JSON 序列化回来）
// ─────────────────────────────────────────────────────────────────────

function inTabReplay(
  chain: ApiChain,
  keyLists: { taskIdKeys: string[]; taskIdUrlParamKeys: string[]; downloadableUrlKeys: string[] },
  submitOnly: boolean
): Promise<{ url?: string; base64?: string; error?: string; debug?: string[]; submitDone?: boolean }> {
  return (async () => {
    const debug: string[] = [];
    debug.push('entered ISOLATED world, chain has submit=' + !!chain.submit + ', polls=' + chain.polls.length + ', final=' + !!chain.final);
    // 重置 abort 标志（每次 replay 重新开始）
    (window as unknown as { __webxport_api_abort?: boolean }).__webxport_api_abort = false;

    function isAborted(): boolean {
      return !!(window as unknown as { __webxport_api_abort?: boolean }).__webxport_api_abort;
    }

    // True if the request's recorded headers include x-s / x-t AND host is xhs.
    // Those platforms (小红书 *.xiaohongshu.com) sign every fetch; chrome.downloads
    // bypasses headers, so we must fetch in-tab with the (pre-refreshed) signed
    // headers. Host gate prevents firing on alimama / similar that happen to send
    // an `x-t` timestamp of their own. (Mirror of shared/signing.ts; this runs
    // inside chrome.scripting.executeScript so can't import.)
    function reqSignedByHeaders(req: { url?: string; requestHeaders?: Array<{ name: string }> } | undefined): boolean {
      if (!req?.requestHeaders || !req?.url) return false;
      let host = '';
      try { host = new URL(req.url).host; } catch { return false; }
      if (!/(?:^|\.)xiaohongshu\.com$/i.test(host)) return false;
      return req.requestHeaders.some(h => /^x-s$|^x-t$/i.test(h.name));
    }

    async function blobToB64(blob: Blob): Promise<string> {
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 8192;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.slice(i, i + chunk)));
      }
      return btoa(binary);
    }

    try {
      // 浏览器自管的 header（这些 fetch 会拒绝/覆盖；不要重放）
      const SKIP_HEADERS = new Set([
        'cookie', 'user-agent', 'accept-encoding', 'host', 'connection',
        'content-length', 'origin', 'referer', 'accept-language',
        'transfer-encoding', 'expect', 'te', 'trailer', 'upgrade',
      ]);

      // 平台业务错误识别。HTTP 200 + JSON body 里 error_code/errorCode/code/status
      // 非 0 / 非 success → 失败。返回错误信息字符串，没问题则 null。
      // PDD: {error_code:40002,error_msg:"操作太过频繁..."}
      // 阿里系: {success:false, errorCode:"...", errorMsg:"..."}
      // 通用: {code:1, msg:"..."}
      function extractBusinessError(data: unknown): string | null {
        if (!data || typeof data !== 'object') return null;
        const o = data as Record<string, unknown>;
        const isZero = (v: unknown) =>
          v === 0 || v === '0' || v === null || v === undefined;
        const errCode = o.error_code ?? o.errorCode ?? o.errno;
        if (errCode !== undefined && !isZero(errCode)) {
          const msg = o.error_msg ?? o.errorMsg ?? o.errorMessage ?? o.message ?? o.msg ?? '';
          return `error_code=${errCode}${msg ? ' ' + msg : ''}`;
        }
        if (o.success === false) {
          const msg = o.errorMsg ?? o.errorMessage ?? o.message ?? o.msg ?? '';
          const ec = o.errorCode ?? o.code ?? '';
          return `success=false${ec ? ' code=' + ec : ''}${msg ? ' ' + msg : ''}`;
        }
        // 注意：不要去看泛 `code` 字段——很多平台用 code=0 / code="200" / code="SUCCESS"
        // 表示成功，code 含义不统一会误判。只信 error_code / success:false 这种明确的。
        return null;
      }

      // ⚠️ 字面复制自 ./url-extractor 的 isDuplicateTaskError。改一边必须同时改另一边。
      // 「重复提交任务」(adstar bizErrorCode 3001) = 任务已存在、文件在下载记录里，
      // 不判死，跳过 submit 结果直接轮询。判定收窄：只认 3001 / 「重复提交」文案。
      function isDuplicateTaskError(data: unknown): boolean {
        let hit = false;
        (function walk(o: unknown, depth: number): void {
          if (hit || depth > 4 || !o || typeof o !== 'object') return;
          const rec = o as Record<string, unknown>;
          const code = rec.bizErrorCode ?? rec.biz_error_code;
          if (code === 3001 || code === '3001') { hit = true; return; }
          for (const k of ['bizErrorDesc', 'biz_error_desc', 'errorMsg', 'error_msg', 'errorMessage', 'message', 'msg']) {
            const v = rec[k];
            if (typeof v === 'string' && v.includes('重复提交')) { hit = true; return; }
          }
          for (const v of Object.values(rec)) walk(v, depth + 1);
        })(data, 0);
        return hit;
      }

      function buildHeaders(req: { requestHeaders?: Array<{ name: string; value?: string }> }, fallback?: Record<string, string>): Record<string, string> {
        // 把录制时捕获的所有 application headers 带过来——除了浏览器管控的
        const out: Record<string, string> = { ...(fallback ?? {}) };
        if (!req.requestHeaders) return out;
        for (const h of req.requestHeaders) {
          const name = h.name.toLowerCase();
          if (SKIP_HEADERS.has(name)) continue;
          if (name.startsWith('sec-')) continue;   // Sec-Fetch-*, Sec-CH-* by Chrome
          if (name.startsWith(':')) continue;       // HTTP/2 pseudo-headers
          if (h.value === undefined) continue;
          out[h.name] = h.value;
        }
        return out;
      }

      // ── 单步：没 submit 的链路 ──
      //
      // 即使 chain.polls.length > 0 也走这条——「polls 但没 submit」往往是录制时
      // 某些 GET 偶然 URL 含 `id=` / `/status` 被 POLL_URL_PATTERNS 误判为 poll。
      // 没 submit 就没"等待任务完成"的语义，那些 GET 不需要重放。
      if (!chain.submit) {
        debug.push('single-step branch (no submit; ' + chain.polls.length + ' false-positive polls ignored)');

        // sign 在 headers 里的 GET（小红书创作者中心 datacenter API）→ 必须 in-tab fetch
        // 才能把我们注入的 x-s/x-t 带上；不然 chrome.downloads 不传 headers 服务器返错误页。
        if (reqSignedByHeaders(chain.final)) {
          debug.push('final has signed headers → fetching in-tab with fresh sign');
          const resp = await fetch(chain.final.url, {
            method: chain.final.method || 'GET',
            credentials: 'include',
            headers: buildHeaders(chain.final),
          });
          const ct = (resp.headers.get('content-type') ?? '').toLowerCase();
          debug.push('final HTTP ' + resp.status + ' ct=' + (ct || '?'));
          if (!resp.ok) return { error: 'final HTTP ' + resp.status, debug };
          // Server may return 200 OK + JSON error body (e.g. "-10086 系统内部错误").
          // Detect non-binary responses upfront so we don't silently save an XLSX
          // that's actually a JSON error page.
          if (ct.startsWith('application/json') || ct.startsWith('text/html') || ct.startsWith('text/plain')) {
            const preview = await resp.text();
            return {
              error: 'final returned non-binary content-type "' + ct + '" — server likely rejected signed request: '
                + preview.slice(0, 300),
              debug,
            };
          }
          const blob = await resp.blob();
          debug.push('blob size=' + blob.size + ' type=' + (blob.type || '?'));
          if (blob.size === 0) return { error: 'final returned empty blob', debug };
          const b64 = await blobToB64(blob);
          return { base64: b64, debug };
        }

        // 发出去之前先看一眼有效期：录制当天签发的 OSS / CDN 地址带 `Expires=<epoch>`，
        // 过期后发出去只会换回 403 / 一个几十字节的错误页，白占一次下载还要等校验超时。
        // 只认 `?Expires=` / `&Expires=`（前面必须是 ? 或 &）——`X-Amz-Expires=3600` 是
        // **时长**不是时刻，当绝对时间读会算成 1970 年、把好地址误判死。
        // ⚠️ 与 shared/frozen-url.ts 的 isExpiredSignedUrl 同规则；这里是 in-tab 运行时
        // （executeScript 序列化过去，import 不跟着走），那边是 background/popup 用。改一边必须同时改另一边。
        const expM = chain.final.url.match(/[?&]Expires=(\d{10,13})(?:&|$)/i);
        if (expM) {
          const expMs = expM[1].length >= 13 ? Number(expM[1]) : Number(expM[1]) * 1000;
          if (Number.isFinite(expMs) && expMs >= 978307200000 && expMs <= 4102444800000 && expMs < Date.now()) {
            return {
              error: '录制时的下载地址已过期（有效期至 ' + new Date(expMs).toISOString().slice(0, 10)
                + '）——这是录制当天一次性签发的链接，需要重录一次',
              debug,
            };
          }
        }

        // 默认：URL 直接交 chrome.downloads（OSS 签名 URL / 抖店 url-signed GET）
        return { url: chain.final.url, debug };
      }

      // ── 多步：submit → (optional poll) → final ──
      debug.push('multi-step branch');
      if (!chain.submit) return { error: 'multi-step chain missing submit', debug };

      // (B) 万相台 findPage 兜底用：注入后 submit body 里的报表日期(第一个 start/begin 的
      // YYYY-MM-DD)。仅当 taskId 认不出 + poll 是 alimama findPage 列表时用它按日期挑新行，
      // 避免抓下载列表里的旧任务行。Carl 实测的 per-taskId 链走不到这，reportDateForRow 无害。
      let reportDateForRow: string | null = null;
      if (chain.submit.bodyText) {
        try {
          const b = JSON.parse(chain.submit.bodyText) as Record<string, unknown>;
          for (const [k, v] of Object.entries(b)) {
            if (/^(start|begin)/i.test(k) && !/compare/i.test(k) && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
              reportDateForRow = v; break;
            }
          }
        } catch { /* 非 JSON body */ }
        if (!reportDateForRow) {
          const m = chain.submit.bodyText.match(/\d{4}-\d{2}-\d{2}/);
          reportDateForRow = m ? m[0] : null;
        }
      }

      // ⚠️ URL 提取逻辑：字面复制自 ./url-extractor。**改一边必须同时改另一边**——
      // 这边是运行时（in-tab，无法 import），那边是单测（vitest 里跑）。
      // test/no-cross-context-imports.test.ts 守 inTabReplay 不再引入外部 import。
      const submitOrigin = (() => {
        try { return new URL(chain.submit.url).origin; } catch { return ''; }
      })();
      const urlOpts = { submitOrigin, keys: keyLists.downloadableUrlKeys as string[] };

      function resolveUrl(u: string, origin: string): string {
        if (/^https?:\/\//.test(u)) return u;
        if (u.startsWith('//') && u.length > 2) return 'https:' + u;
        if (u.startsWith('/') && !u.startsWith('//') && origin) return origin + u;
        return u;
      }

      function findDownloadableUrl(obj: unknown): string | null {
        if (obj === null || obj === undefined) return null;
        if (typeof obj === 'string') {
          const isAbs = /^https?:\/\//.test(obj);
          const isProtoRel = obj.startsWith('//') && obj.length > 2;
          const isPath = obj.startsWith('/') && obj.length > 1 && !obj.startsWith('//');
          if (!isAbs && !isProtoRel && !isPath) return null;
          if (/\.(xlsx?|csv|pdf|zip|docx?)(\?|$)/i.test(obj)) return resolveUrl(obj, urlOpts.submitOrigin);
          if (/\.(oss|cos|s3|cloudfront|qcloud|amazonaws|cdn)\./i.test(obj)) return resolveUrl(obj, urlOpts.submitOrigin);
          if (/[?&](Signature|Expires|sign|signature)=/i.test(obj)) return resolveUrl(obj, urlOpts.submitOrigin);
          return null;
        }
        if (typeof obj !== 'object') return null;
        const o = obj as Record<string, unknown>;
        for (const k of urlOpts.keys) {
          const v = o[k];
          if (typeof v !== 'string') continue;
          if (/^https?:\/\//.test(v)) return v;
          if (v.startsWith('//') && v.length > 2) return resolveUrl(v, urlOpts.submitOrigin);
          if (v.startsWith('/') && v.length > 1) return resolveUrl(v, urlOpts.submitOrigin);
        }
        for (const v of Object.values(o)) {
          const found = findDownloadableUrl(v);
          if (found) return found;
        }
        return null;
      }

      function isListyResponse(obj: unknown): boolean {
        if (!obj || typeof obj !== 'object') return false;
        if (Array.isArray(obj)) {
          if (obj.length < 2) return false;
          let withId = 0;
          for (const item of obj) {
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>;
              for (const k of ['id', 'task_id', 'taskId', 'report_id', 'reportId', 'job_id', 'jobId', 'export_id', 'exportId']) {
                if (rec[k] !== undefined) { withId++; break; }
              }
            }
          }
          return withId >= 2;
        }
        for (const v of Object.values(obj as Record<string, unknown>)) {
          if (isListyResponse(v)) return true;
        }
        return false;
      }

      function findUrlForTask(obj: unknown, taskId: string): { found: boolean; url: string | null } {
        function objMentionsTaskId(o: unknown): boolean {
          if (!o || typeof o !== 'object') return false;
          const rec = o as Record<string, unknown>;
          for (const v of Object.values(rec)) {
            if (v === taskId) return true;
            if (typeof v === 'number' && String(v) === taskId) return true;
          }
          return false;
        }
        function searchSubtree(o: unknown): { found: boolean; url: string | null } {
          if (!o || typeof o !== 'object') return { found: false, url: null };
          if (objMentionsTaskId(o)) {
            const u = findDownloadableUrl(o);
            return { found: true, url: u };
          }
          const entries = Array.isArray(o) ? o : Object.values(o as Record<string, unknown>);
          for (const v of entries) {
            const r = searchSubtree(v);
            if (r.found) return r;
          }
          return { found: false, url: null };
        }
        return searchSubtree(obj);
      }

      // ⚠️ 字面复制自 ./url-extractor 的 pickListRowUrlByDate。改一边必须同时改另一边。
      // (B) findPage LIST 兜底：taskId 认不出时，按报表日期从列表里挑那条【新行】的下载 URL，
      // 别抓第一条(往往旧任务)。只碰 name/file/title 字段的日期(不看生成时间)。挑不到→null 继续轮询。
      function pickListRowUrlByDate(obj: unknown, targetDate: string): string | null {
        function findRowArray(o: unknown): Array<Record<string, unknown>> | null {
          if (Array.isArray(o)) {
            const objs = o.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
            if (objs.length > 0) return objs;
          }
          if (o && typeof o === 'object') {
            for (const v of Object.values(o as Record<string, unknown>)) {
              const r = findRowArray(v);
              if (r) return r;
            }
          }
          return null;
        }
        const rows = findRowArray(obj);
        if (!rows) return null;
        for (const row of rows) {
          const mentionsDate = Object.entries(row).some(
            ([k, v]) => /name|file|title/i.test(k) && typeof v === 'string' && v.includes(targetDate),
          );
          if (!mentionsDate) continue;
          const u = findDownloadableUrl(row);
          if (u) return u;
        }
        return null;
      }

      // 1. submit
      const submitInit: RequestInit = {
        method: chain.submit.method,
        credentials: 'include',
      };
      const headers = buildHeaders(chain.submit);
      if (chain.submit.bodyText) {
        if (!headers['Content-Type'] && !headers['content-type']) {
          const trimmed = chain.submit.bodyText.trim();
          headers['Content-Type'] = trimmed.startsWith('{') || trimmed.startsWith('[')
            ? 'application/json'
            : 'application/x-www-form-urlencoded';
        }
        submitInit.body = chain.submit.bodyText;
      } else if (chain.submit.bodyFormData) {
        const params = new URLSearchParams();
        for (const [k, vs] of Object.entries(chain.submit.bodyFormData)) {
          for (const v of vs) params.append(k, String(v));
        }
        headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded';
        submitInit.body = params.toString();
      }
      submitInit.headers = headers;

      debug.push('submit: ' + chain.submit.method + ' ' + chain.submit.url.slice(0, 80));
      // 关键诊断：实际发出去的 body 是什么。AI 改参数后，这条 log 是验证 substitution
      // 真的写进了的最直接证据——日期参数没替换好的话这里能立刻看出来。
      // 截到 4000 字符——之前 300 太短，平台 body 常常含多个嵌套日期字段（如
      // 小红书 blockKeys[].startDate / 巨量 dateRangeFilter），看不全就没法定位
      // "为什么 startDate 替换了，服务器还是返回旧日期"。
      if (typeof submitInit.body === 'string') {
        debug.push('submit req body: ' + submitInit.body.slice(0, 4000));
      }
      // 选 transport。阿里系（alimama / tmall / taobao）的反爬钩 jQuery
      // $.ajax 这一层——它在内部生成 XHR 实例时给请求打了标记，被钩的
      // send 看到标记才会注入 csrfId/bx-v。原始 XHR / fetch 没标记就被
      // 拦截器跳过不签，结果就是 403。所以这些 host 必须走 window.$.ajax。
      const isAlibabaHost = (() => {
        try {
          const h = new URL(chain.submit.url).host;
          return /(?:^|\.)alimama\.com$/i.test(h)
            || /(?:^|\.)tmall\.com$/i.test(h)
            || /(?:^|\.)taobao\.com$/i.test(h);
        } catch { return false; }
      })();
      let submitStatus: number;
      let submitText: string;
      type AnyWin = Window & { $?: (...args: unknown[]) => unknown; jQuery?: (...args: unknown[]) => unknown };
      const jq = (window as AnyWin).$ ?? (window as AnyWin).jQuery;
      const jqAjax = jq && typeof (jq as unknown as { ajax?: unknown }).ajax === 'function'
        ? (jq as unknown as { ajax: (opts: Record<string, unknown>) => unknown }).ajax
        : null;
      if (isAlibabaHost && jqAjax) {
        debug.push('using jQuery $.ajax (alimama-family interceptor hooks at this layer)');
        const ajaxResult = await new Promise<{ status: number; text: string }>((resolve) => {
          jqAjax({
            url: chain.submit!.url,
            type: chain.submit!.method,
            contentType: headers['Content-Type'] || headers['content-type'] || 'application/json;charset=UTF-8',
            data: typeof submitInit.body === 'string' ? submitInit.body : undefined,
            xhrFields: { withCredentials: true },
            // 不管成功失败都走 complete——我们要的是 status + responseText，
            // 不靠 success/error 区分（jQuery 把 2xx 算 success，其他全部失败回调）。
            complete: (jqXHR: { status: number; responseText: string }) => {
              resolve({ status: jqXHR.status, text: jqXHR.responseText });
            },
          });
        });
        submitStatus = ajaxResult.status;
        submitText = ajaxResult.text;
      } else if (isAlibabaHost) {
        debug.push('WARNING: alimama host but jQuery not loaded; falling back to raw XHR (likely 403)');
        const xhrResult = await new Promise<{ status: number; text: string }>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open(chain.submit!.method, chain.submit!.url, true);
          xhr.withCredentials = true;
          xhr.responseType = 'text';
          for (const [k, v] of Object.entries(headers)) {
            try { xhr.setRequestHeader(k, v); } catch {}
          }
          xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
          xhr.onerror = () => reject(new Error('XHR network error'));
          xhr.send(typeof submitInit.body === 'string' ? submitInit.body : null);
        }).catch(() => ({ status: 0, text: '' }));
        submitStatus = xhrResult.status;
        submitText = xhrResult.text;
      } else {
        const submitResp = await fetch(chain.submit.url, submitInit);
        submitStatus = submitResp.status;
        submitText = await submitResp.text();
      }
      debug.push('submit HTTP ' + submitStatus);
      if (submitStatus < 200 || submitStatus >= 300) return { error: 'submit HTTP ' + submitStatus, debug };
      // submitOnly：建任务请求已 2xx，任务已在服务器排队生成。后续（导航下载中心 + 按日期
      // 点下载）由 runner 的京东下载中心编排接管——这里到此为止，不跑被反爬挡死的 getTaskList。
      if (submitOnly) { debug.push('submitOnly: task submitted (HTTP ' + submitStatus + '), handing off'); return { debug, submitDone: true }; }
      // 服务器 200 但 body 不是 JSON（比如 CDN 拦截 / 鉴权过期返回 HTML 错误页）
      // → 不要让 chain crash，明确报错让上层走诊断 / fallback。
      let submitData: unknown;
      try {
        submitData = JSON.parse(submitText);
      } catch {
        debug.push('submit response not JSON (first 200 chars): ' + submitText.slice(0, 200));
        return { error: 'submit HTTP 200 but response is not JSON (likely HTML error page or anti-bot challenge)', debug };
      }
      debug.push('submit body: ' + JSON.stringify(submitData).slice(0, 200));

      // 2. Try direct URL extraction from submit response (生意参谋 / pdd 推广:
      //    submit 直接返回 OSS/CDN URL)。要先于 error_code 检查——平台间的
      //    "成功码"约定不一致（pdd 推广用 error_code:1000 表示成功，pdd 订单用
      //    error_code:0），但"响应里有可下载 URL"是跨平台稳定的成功信号。
      let finalUrl: string | null = findDownloadableUrl(submitData);
      if (finalUrl) {
        debug.push('found download URL directly in submit response, skipping poll');
      }

      // 没拿到 URL 才检查业务错误码：pdd 订单 5min 冷却时 HTTP 200 + error_code=40002
      // 这种纯失败情况——避免被默默走 poll 拿到旧 task 的 URL。
      // 例外（2026-07-16 淘宝星河）：「重复提交任务」(bizErrorCode 3001) ≠ 失败——
      // 任务已存在、文件就在下载记录里。放行进 poll（filelink 带录制 idList，会返回
      // 同一任务的新鲜签名 URL）；此时 submit 响应是错误体，taskId 提取一律跳过，
      // 直接用录制的 poll URL 原样轮询。其他业务错误（权限/参数/频控）照旧判死。
      let duplicateTolerated = false;
      if (!finalUrl) {
        const bizErr = extractBusinessError(submitData);
        if (bizErr) {
          if (isDuplicateTaskError(submitData) && chain.polls.length > 0) {
            duplicateTolerated = true;
            debug.push('submit duplicate-task error tolerated → skipping taskId extraction, polling recorded URL: ' + bizErr);
          } else {
            return { error: 'submit business error: ' + bizErr, debug };
          }
        }
      }
      // 放行后 polls 若也失败，报错要能区分「3001 放行后 poll 失败」两层语义
      const dupErrPrefix = () => duplicateTolerated ? 'submit 重复提交(3001)已放行、轮询下载记录仍失败 → ' : '';

      // 3. If submit didn't yield a URL and we have a poll template, poll until ready
      //    Handles two patterns:
      //      - per-task (小红书千帆): poll URL has task_id, response is single task's status
      //      - list (生意参谋):      poll URL is list endpoint, response has all tasks
      if (!finalUrl && chain.polls.length > 0) {
        // Two-pass: pass 1 = explicit keys deeply; pass 2 = standalone hex (fallback).
        // Otherwise a top-level `traceId` (hex) would shadow a deeper `data.id`.
        function findTaskId(obj: unknown): string | null {
          const fromKeys = findByKeys(obj);
          if (fromKeys) return fromKeys;
          return findHexString(obj);
        }
        // Candidate-priority-first: search the WHOLE tree for the highest-priority
        // key before considering the next one. Otherwise a deeper `requestId`
        // would win over a nearby `taskId` just because of recursion order
        // (千帆 submit returns both — taskId is the right one).
        function findByKeys(obj: unknown): string | null {
          const PRIORITY = keyLists.taskIdKeys;
          function searchKey(o: unknown, key: string): string | null {
            const stack: unknown[] = [o];
            while (stack.length) {
              const cur = stack.shift();
              if (!cur || typeof cur !== 'object') continue;
              const rec = cur as Record<string, unknown>;
              if (key in rec) {
                const v = rec[key];
                if (typeof v === 'string' && v.length > 0) return v;
                if (typeof v === 'number' && Number.isInteger(v) && v > 100000) return String(v);
              }
              for (const v of Object.values(rec)) stack.push(v);
            }
            return null;
          }
          for (const k of PRIORITY) {
            const v = searchKey(obj, k);
            if (v) return v;
          }
          return null;
        }
        function findHexString(obj: unknown): string | null {
          if (typeof obj === 'string') {
            if (/^[0-9a-fA-F]{16,40}$/.test(obj)) return obj;
            return null;
          }
          if (obj === null || typeof obj !== 'object') return null;
          for (const v of Object.values(obj as Record<string, unknown>)) {
            const found = findHexString(v);
            if (found) return found;
          }
          return null;
        }

        // isListyResponse + findUrlForTask 抽到 ./url-extractor 了，看那边的定义

        // ⚠️ 字面复制自 ./url-extractor 的 recordedLongId / findTaskIdByShape。改一边必须同时改另一边。
        // 京东商智这类导出：submit 返回的新 taskId 不在 taskIdKeys 白名单里、且是 19 位数字
        // （JSON.parse 会丢精度），findTaskId 认不出 → 退回 poll 录制时写死的旧 taskId → 抓旧文件。
        // 兜底：用录制 poll/final URL 里 taskId 的「位数」当模板，去原始响应文本里认新 ID。
        function recordedLongId(urls: string[]): string | null {
          for (const u of urls) {
            const m = (u || '').match(/\d{16,}/);
            if (m) return m[0];
          }
          return null;
        }
        function findTaskIdByShape(rawResponseText: string, recordedId: string): string | null {
          if (!recordedId) return null;
          // 负向边界：只认正好 recordedId.length 位的完整数字，别把更长数字的子串切出来当 taskId。
          const re = new RegExp(`(?<!\\d)\\d{${recordedId.length}}(?!\\d)`, 'g');
          for (const m of rawResponseText.match(re) || []) {
            if (m !== recordedId) return m;
          }
          return null;
        }

        // duplicateTolerated：submit 响应是错误体（无新 taskId 可挖，挖了只会抓到
        // resultCode/traceId 之类的假货），跳过全部提取，用录制 poll URL 原样轮询。
        let taskId = duplicateTolerated ? null : findTaskId(submitData);
        if (!taskId && !duplicateTolerated) {
          const recordedId = recordedLongId([...chain.polls.map(p => p.url), chain.final ? chain.final.url : '']);
          const shaped = recordedId ? findTaskIdByShape(submitText, recordedId) : null;
          if (shaped) {
            taskId = shaped;
            debug.push('task_id by shape-match (recorded len=' + (recordedId as string).length + '): ' + shaped);
          }
        }
        // Case B（京东商智下载中心）：submit 不回 taskId，从兄弟接口 getTaskList 按「报表日期」捞。
        // submit 刚建的任务秒级出现在列表里，轮询直到该日期任务出现；其就绪与否由下面的
        // getFileLink poll 循环兜（generating 时 getFileLink 无 URL → 继续轮询）。
        // ⚠️ jdTaskListUrl / reportDateFromBody / pickTaskIdByDate 字面复制自 ./url-extractor，改一边必须同步另一边。
        if (!taskId && !duplicateTolerated) {
          function jdTaskListUrl(pollUrls: string[]): string | null {
            for (const u of pollUrls) {
              if (/\/downloadCenter\/getFileLink\b/.test(u || '')) {
                try {
                  const url = new URL(u);
                  url.pathname = url.pathname.replace(/getFileLink(\.ajax)?$/, 'getTaskList$1');
                  url.search = '';
                  return url.toString();
                } catch { return null; }
              }
            }
            return null;
          }
          function reportDateFromBody(bodyText: string | undefined): string | null {
            if (!bodyText) return null;
            try {
              const obj = JSON.parse(bodyText) as Record<string, unknown>;
              for (const [k, v] of Object.entries(obj)) {
                if (/^(start|begin)/i.test(k) && !/compare/i.test(k) && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
              }
            } catch { /* 非 JSON，正则兜底 */ }
            const m = bodyText.match(/\d{4}-\d{2}-\d{2}/);
            return m ? m[0] : null;
          }
          function pickTaskIdByDate(o2: unknown, targetDate: string, idKeys: string[]): string | null {
            function findTaskArray(o: unknown): Record<string, unknown>[] | null {
              if (Array.isArray(o)) {
                const objs = o.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
                if (objs.length > 0 && objs.some(x => idKeys.some(k => k in x))) return objs;
              }
              if (o && typeof o === 'object') {
                for (const v of Object.values(o as Record<string, unknown>)) {
                  const r = findTaskArray(v);
                  if (r) return r;
                }
              }
              return null;
            }
            const tasks = findTaskArray(o2);
            if (!tasks) return null;
            for (const t of tasks) {
              const mentionsDate = Object.entries(t).some(([k, v]) => /name|file|title/i.test(k) && typeof v === 'string' && v.includes(targetDate));
              if (!mentionsDate) continue;
              for (const k of idKeys) {
                const v = t[k];
                if (typeof v === 'string' && v.length > 0) return v;
                if (typeof v === 'number' && Number.isInteger(v)) return String(v);
              }
            }
            return null;
          }
          const listUrl = jdTaskListUrl(chain.polls.map(p => p.url));
          const reportDate = reportDateFromBody(typeof submitInit.body === 'string' ? submitInit.body : undefined);
          if (listUrl && reportDate) {
            debug.push('Case-B download-center: list=' + listUrl.slice(0, 80) + ' date=' + reportDate);
            for (let i = 0; i < 40; i++) {
              if (isAborted()) return { error: 'aborted by user', debug };
              try {
                const lr = await fetch(listUrl, { method: 'GET', credentials: 'include', headers: buildHeaders(chain.polls[0]) });
                const txt = await lr.text();
                if (i === 0) debug.push('getTaskList HTTP ' + lr.status + ' ct=' + (lr.headers.get('content-type') || '?') + ' body[0..240]: ' + txt.slice(0, 240));
                const parsed = JSON.parse(txt);
                const picked = pickTaskIdByDate(parsed, reportDate, keyLists.taskIdKeys);
                if (picked) { taskId = picked; debug.push('task_id from getTaskList[' + reportDate + '] attempt ' + i + ': ' + picked); break; }
                if (i === 0 || i === 8 || i === 20) {
                  const names = JSON.stringify(parsed).match(/"taskName":"[^"]*"/g) || [];
                  const hit = names.filter(n => n.indexOf(reportDate) >= 0).length;
                  debug.push('getTaskList attempt ' + i + ': ' + names.length + ' tasks total, ' + hit + ' match ' + reportDate + (names[0] ? ' | newest=' + names[0].slice(0, 80) : ''));
                }
              } catch (e) { debug.push('getTaskList err (attempt ' + i + '): ' + (e as Error).message); }
              await new Promise(r => setTimeout(r, 1500));
            }
            if (!taskId) debug.push('Case-B: no task matching ' + reportDate + ' after 40 attempts (60s)');
          }
        }
        if (taskId) debug.push('task_id=' + taskId);
        else debug.push('no task_id detected — will poll as-is and accept any URL in response');

        // 递归在 JSON 对象里把任意 taskIdKeys 字段值替换为新 taskId。返回 true 表示
        // 至少替换了一处。POST poll body 的 jobId 注入用——拼多多 task/getUrl 必备。
        function substituteIdInObject(obj: unknown, taskIdKeys: string[], newId: string): boolean {
          if (!obj || typeof obj !== 'object') return false;
          let mutated = false;
          const o = obj as Record<string, unknown>;
          for (const k of Object.keys(o)) {
            if (taskIdKeys.includes(k)) {
              const cur = o[k];
              if (typeof cur === 'number') {
                const asNum = Number(newId);
                o[k] = Number.isFinite(asNum) ? asNum : newId;
              } else {
                o[k] = newId;
              }
              mutated = true;
            } else if (typeof o[k] === 'object') {
              if (substituteIdInObject(o[k], taskIdKeys, newId)) mutated = true;
            }
          }
          return mutated;
        }

        // 选最像"返回下载 URL"的那个 poll 作为主循环。优先级：
        //   1. URL path 含 getUrl / getDownloadUrl / fetchUrl 这类"拿 URL"关键字的
        //      POST（拼多多 task/getUrl 走这条）—— 不分 method，path 关键字胜出
        //   2. 其他 POST poll —— task/list / task/query 之类"列任务"端点（次要）
        //   3. URL path 含 url/query/download 的 GET（小红书千帆这类）
        //   4. 最后一个 poll 兜底
        function pickPollTemplate(polls: typeof chain.polls): { url: string; req: typeof polls[0] } {
          const isUrlRetrievalPath = (u: string) => {
            try {
              const path = new URL(u).pathname.toLowerCase();
              return /\/(get|fetch)(url|fileurl|downloadurl|file[_-]?url|download[_-]?url)\b/.test(path);
            } catch { return false; }
          };
          for (const p of polls) {
            if (isUrlRetrievalPath(p.url)) return { url: p.url, req: p };
          }
          for (const p of polls) {
            if (p.method === 'POST') return { url: p.url, req: p };
          }
          for (const p of polls) {
            try {
              const path = new URL(p.url).pathname.toLowerCase();
              // ⚠️ 与 src/shared/poll-picker.ts 的 DEFAULT_PREFERRED_POLL_PATHS 镜像，改一边必须同时改另一边。
              // link\b：淘宝星河 union.adstar.ufc.rpt.filelink.json 这类「换下载链接」端点。
              if (/url\b|query|getdownload|fetchurl|geturl|link\b/i.test(path)) {
                return { url: p.url, req: p };
              }
            } catch {}
          }
          const last = polls[polls.length - 1];
          return { url: last.url, req: last };
        }
        const picked = pickPollTemplate(chain.polls);
        const pollUrlTemplate = picked.url;
        const pollReq = picked.req;
        debug.push('picked poll template: ' + pollUrlTemplate.slice(0, 100));

        // Substitute task_id into URL query if a known param name is present
        let pollUrl = pollUrlTemplate;
        if (taskId) {
          try {
            const u = new URL(pollUrlTemplate);
            for (const key of keyLists.taskIdUrlParamKeys) {
              if (u.searchParams.has(key)) {
                u.searchParams.set(key, taskId);
                debug.push('substituted ' + key + '=' + taskId + ' in poll URL');
                break;
              }
            }
            pollUrl = u.toString();
          } catch {
            // not a parseable URL — leave alone
          }
        }
        debug.push('poll URL: ' + pollUrl.slice(0, 100));

        // (B) 这个 poll 是不是阿里妈妈万相台的 findPage 下载列表？是的话，taskId 认不出时
        // 走「按报表日期挑新行」兜底，而不是抓列表第一条旧任务。host+path 双闸，别的平台零影响。
        const isAlimamaFindPage = (() => {
          try {
            const u = new URL(pollUrl);
            return /(?:^|\.)alimama\.com$/i.test(u.host) && /findpage|report\/async/i.test(u.pathname);
          } catch { return false; }
        })();

        // POST poll（拼多多 task/getUrl 模式）：用提交时 body 当模板，把里面的 jobId
        // 字段替换成 submit 返回的新 jobId。recorded body 是
        // `{"jobId":839461591}`，replay 时要写成 `{"jobId":<NEW_JOBID>}`。
        // poll body：优先 bodyText（JSON 等）；没有就用表单 bodyFormData 重建。
        // BigSeller 的 getProgress 是表单编码——progressKey 在 bodyFormData 里、bodyText 为空。
        // 旧代码只认 bodyText → 裸发空 body → 服务器 "missing params"。
        let pollBodyText: string | undefined = pollReq.bodyText;
        let pollForm: Record<string, string[]> | undefined;
        if (!pollBodyText && pollReq.bodyFormData) {
          pollForm = {};
          for (const [k, vs] of Object.entries(pollReq.bodyFormData)) pollForm[k] = [...vs];
        }
        function encodeForm(fd: Record<string, string[]>): string {
          const sp = new URLSearchParams();
          for (const [k, vs] of Object.entries(fd)) for (const v of vs) sp.append(k, v);
          return sp.toString();
        }
        if (pollReq.method === 'POST' && taskId && pollBodyText) {
          try {
            const parsed = JSON.parse(pollBodyText);
            const replaced = substituteIdInObject(parsed, keyLists.taskIdKeys, taskId);
            if (replaced) {
              pollBodyText = JSON.stringify(parsed);
              debug.push('substituted ' + taskId + ' in POST poll body');
            }
          } catch {
            // Body 不是 JSON——保持原样
          }
        }

        // ── 值联动兜底（unknown-token 异步导出，如 BigSeller）───────────────
        // 触发条件：上面所有 taskId 检测都失败（taskId 仍为 null）。
        // 原理：录制时的 poll URL/body 里存着旧凭证（如
        // `progress:sale:after:<旧uuid>`），重放时新 submit 响应里有个「同前缀、
        // 仅尾部不同」的新凭证。按【值】把旧的整串替换成新的——不依赖字段名、
        // 不依赖凭证格式、能穿透数组包装（BigSeller 的 progressKey 是数组）。
        // 现有机制（findTaskId 按白名单字段名 / 19 位数字形态）都认不出这种凭证。
        // 局限：只认「变化部分在尾部」的凭证（prefix:uuid 这类）；纯整串变化的
        // 凭证需要录制时的 submit 响应做精确联动，暂不处理。
        if (!taskId && !duplicateTolerated && submitData) {
          function collectStrings(o: unknown, out: string[]): void {
            if (typeof o === 'string') { out.push(o); return; }
            if (!o || typeof o !== 'object') return;
            for (const v of Object.values(o as Record<string, unknown>)) collectStrings(v, out);
          }
          function commonPrefixLen(a: string, b: string): number {
            const n = Math.min(a.length, b.length);
            let i = 0;
            while (i < n && a[i] === b[i]) i++;
            return i;
          }
          const idLike = (s: string) => /^[0-9A-Za-z_-]*$/.test(s);
          // 像凭证的候选：≥16 字、不含空格、不是 URL、不是日期/时间（YYYY-MM-DD 开头）
          const tokenish = (v: string) =>
            v.length >= 16 && !v.includes(' ') && !v.startsWith('http') && !/^\d{4}-\d{2}-\d{2}/.test(v);
          const freshStrings: string[] = [];
          collectStrings(submitData, freshStrings);
          // 候选旧凭证只从 poll body/URL 的【值】里取——不扫 key、不扫原文，避免误换字段名
          const oldVals: string[] = [];
          if (pollReq.bodyText) {
            try { collectStrings(JSON.parse(pollReq.bodyText), oldVals); } catch { /* 非 JSON body */ }
          }
          if (pollForm) {
            for (const vs of Object.values(pollForm)) for (const v of vs) oldVals.push(v);
          }
          try {
            for (const v of new URL(pollUrlTemplate).searchParams.values()) oldVals.push(v);
          } catch { /* 不可解析的 URL */ }
          const oldCandidates = oldVals.filter(tokenish);
          const pairs: Array<{ from: string; to: string }> = [];
          const seen = new Set<string>();
          for (const oldVal of oldCandidates) {
            if (seen.has(oldVal)) continue;
            let best: { to: string; cp: number } | null = null;
            for (const newVal of freshStrings) {
              if (newVal === oldVal) { best = null; break; } // 已一致，无需换
              const cp = commonPrefixLen(oldVal, newVal);
              // 前缀够长（≥12）、尾部确实不同、两边尾部都是 id 字符、newVal 不是纯前缀
              if (cp >= 12 && cp < oldVal.length
                  && newVal.slice(cp).length > 0
                  && idLike(oldVal.slice(cp)) && idLike(newVal.slice(cp))
                  && (!best || cp > best.cp)) {
                best = { to: newVal, cp };
              }
            }
            if (best) { pairs.push({ from: oldVal, to: best.to }); seen.add(oldVal); }
          }
          if (pairs.length) {
            for (const { from, to } of pairs) {
              // URL：用 searchParams 重建（URL 串里的值是 %xx 编码的，不能裸字符串替换）
              try {
                const u = new URL(pollUrl);
                let changed = false;
                for (const [k, v] of [...u.searchParams.entries()]) {
                  if (v.includes(from)) { u.searchParams.set(k, v.split(from).join(to)); changed = true; }
                }
                if (changed) pollUrl = u.toString();
              } catch { /* 非 URL */ }
              // JSON body：值未编码，直接字符串替换
              if (pollBodyText) pollBodyText = pollBodyText.split(from).join(to);
              // 表单 body：在解码值上替换，稍后统一编码（避免 %3A 编码让前缀匹配失效）
              if (pollForm) {
                for (const k of Object.keys(pollForm)) pollForm[k] = pollForm[k].map(v => v.split(from).join(to));
              }
            }
            debug.push('relinked ' + pairs.length + ' opaque token(s) by prefix-match: '
              + pairs.map(p => p.from.slice(0, 24) + '…→' + p.to.slice(0, 24) + '…').join(', '));
          }
        }

        // 表单 poll：把（relink 后的）表单结构编码成最终发送串
        if (pollForm && !pollBodyText) pollBodyText = encodeForm(pollForm);

        // Fire all non-loop captured polls once as "side-effect triggers".
        // Some platforms (生意参谋) require explicit GET .../download.json?id=N to
        // actually kick off file generation; without it, the polled URL endpoint
        // returns 500 because the task was created but never enqueued for processing.
        const seenSidekickUrls = new Set<string>([pollUrl]);
        function substituteIdIn(urlStr: string): string {
          if (!taskId) return urlStr;
          try {
            const u = new URL(urlStr);
            for (const key of keyLists.taskIdUrlParamKeys) {
              if (u.searchParams.has(key)) {
                u.searchParams.set(key, taskId);
                break;
              }
            }
            return u.toString();
          } catch {
            return urlStr;
          }
        }
        for (const sp of chain.polls) {
          if (sp === pollReq) continue;
          const subUrl = substituteIdIn(sp.url);
          if (seenSidekickUrls.has(subUrl)) continue;
          seenSidekickUrls.add(subUrl);
          try {
            // Sidekick 也要按原 method 来。拼多多 task/list 是 POST，用 GET 发会
            // 405——之前默认 GET 是因为生意参谋的 sidekick 全是 GET。
            const spInit: RequestInit = {
              method: sp.method,
              credentials: 'include',
              headers: buildHeaders(sp),
            };
            if (sp.method === 'POST' && sp.bodyText) {
              const h = spInit.headers as Record<string, string>;
              if (!h['Content-Type'] && !h['content-type']) {
                h['Content-Type'] = 'application/json';
              }
              spInit.body = sp.bodyText;
            }
            const r = await fetch(subUrl, spInit);
            debug.push('sidekick ' + sp.method + ' ' + subUrl.slice(0, 70) + ' → HTTP ' + r.status);
          } catch (e) {
            debug.push('sidekick err: ' + ((e as Error)?.message || String(e)));
          }
        }

        // 预算 180s：慢异步导出平台（淘宝星河 adstar 实测生成 50s~2min17s）60s 不够。
        // 每轮都查 isAborted()，用户可随时掐；连续 4xx 仍然 5 次即断，不会白等 3 分钟。
        const maxAttempts = 120;
        const pollIntervalMs = 1500;
        const maxConsecutive4xx = 5;
        const pollHeaders = buildHeaders(pollReq);
        // 诊断：dump 真正发出去的 poll 请求（凭证替换后）。这是新平台异步导出
        // 适配最关键的信号——能看出任务 token 该塞进哪个字段。
        debug.push('poll req: ' + pollReq.method + ' ' + pollUrl.slice(0, 120)
          + (pollReq.method === 'POST' ? ' body: ' + (pollBodyText || '(none)').slice(0, 2000) : ''));
        let lastPollSnippet = '';
        let consecutive4xx = 0;
        for (let i = 0; i < maxAttempts; i++) {
          if (isAborted()) return { error: 'aborted by user', debug };
          await new Promise(r => setTimeout(r, pollIntervalMs));
          if (isAborted()) return { error: 'aborted by user', debug };
          let pollResp: Response;
          try {
            // POST poll（url-retrieval）走 POST + 替换过 jobId 的 body
            const pollInit: RequestInit = {
              method: pollReq.method,
              credentials: 'include',
              headers: pollHeaders,
            };
            if (pollReq.method === 'POST' && pollBodyText) {
              if (pollForm) {
                // 我们一定把表单编码成 urlencoded，CT 必须强制对齐——录制头里若带着
                // multipart（boundary）CT，配 urlencoded body 会被服务器拒。先删后设。
                delete pollHeaders['Content-Type'];
                delete pollHeaders['content-type'];
                pollHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
              } else if (!pollHeaders['Content-Type'] && !pollHeaders['content-type']) {
                pollHeaders['Content-Type'] = 'application/json';
              }
              pollInit.body = pollBodyText;
            }
            pollResp = await fetch(pollUrl, pollInit);
          } catch (e) {
            lastPollSnippet = 'fetch err: ' + (e as Error).message;
            continue;
          }
          if (pollResp.status >= 400 && pollResp.status < 500) {
            consecutive4xx++;
            lastPollSnippet = 'HTTP ' + pollResp.status;
            if (consecutive4xx >= maxConsecutive4xx) {
              return { error: dupErrPrefix() + 'poll auth failed (' + consecutive4xx + ' consecutive ' + pollResp.status + 's)', debug };
            }
            continue;
          }
          consecutive4xx = 0;
          if (!pollResp.ok) {
            lastPollSnippet = 'HTTP ' + pollResp.status;
            continue;
          }
          let pollData: unknown;
          try {
            pollData = await pollResp.json();
          } catch {
            lastPollSnippet = 'non-JSON response';
            continue;
          }

          // task-aware URL extraction
          //
          // Two response shapes to distinguish:
          //   - list (multi-task): array of objects each with id-like field → must
          //     match our task_id to avoid downloading some OTHER task's file
          //   - per-task (single object): take any URL in response — it's ours
          //
          // Bad heuristic (replaced): "any 6+ digit number elsewhere = list" → false
          // positive on OSS URLs (Expires=1778..., enterpriseId=2220..., file hashes).
          let url: string | null = null;
          if (taskId) {
            if (isListyResponse(pollData)) {
              const r = findUrlForTask(pollData, taskId);
              if (r.found) url = r.url;
              // else: our task not yet in list (still running) → wait
            } else {
              // Per-task response: any URL is ours
              url = findDownloadableUrl(pollData);
            }
          } else if (isAlimamaFindPage && reportDateForRow && isListyResponse(pollData)) {
            // (B) taskId 认不出 + 万相台 findPage 列表 → 按报表日期挑新行，别抓第一条旧任务。
            // 挑不到(该日期任务还没生成)→ url 仍 null → 继续轮询，绝不退回抓旧行。
            url = pickListRowUrlByDate(pollData, reportDateForRow);
            if (url) debug.push('(B) findPage: picked row by report date ' + reportDateForRow);
          } else {
            url = findDownloadableUrl(pollData);
          }

          if (url) {
            finalUrl = url;
            debug.push('poll #' + (i + 1) + ' got url');
            break;
          }
          lastPollSnippet = JSON.stringify(pollData).slice(0, 500);
        }

        if (!finalUrl) {
          return { error: dupErrPrefix() + 'poll exhausted (last response: ' + lastPollSnippet + ')', debug };
        }
      }

      if (!finalUrl) {
        return {
          error: 'no download URL: submit response had none AND no poll template recorded. submit body: '
            + JSON.stringify(submitData).slice(0, 300),
          debug,
        };
      }
      debug.push('finalUrl: ' + finalUrl.slice(0, 100));

      // 5. 把 URL 交给 background — chrome.downloads.download 不走 tab CORS，
      //    OSS / CDN / 同源全适用。
      if (isAborted()) return { error: 'aborted by user', debug };
      debug.push('returning final URL for chrome.downloads.download');
      return { url: finalUrl, debug };
    } catch (e) {
      return { error: 'in-tab replay exception: ' + ((e as Error)?.message || String(e)), debug };
    }
  })();
}

// ─────────────────────────────────────────────────────────────────────
// 字节系 MAIN-world fetch path
//
// bdms wraps window.fetch on page load. We strip stale signing params from
// the captured URL (a_bogus / msToken / verifyFp / fp / _lid), then fetch
// the clean URL in MAIN world. bdms intercepts and re-signs with fresh
// values bound to whatever date / params we just substituted in.
// ─────────────────────────────────────────────────────────────────────

async function replayBytedanceMainWorldFetch(
  tabId: number,
  chain: ApiChain
): Promise<ApiReplayResult> {
  if (!chain.final?.url) return { ok: false, error: 'bytedance replay: missing final url' };

  const u = new URL(chain.final.url);
  for (const p of BYTEDANCE_SIGN_QUERY_PARAMS) u.searchParams.delete(p);
  const cleanUrl = u.toString();
  console.log('[api-replay] bdms clean URL (signing params stripped):', cleanUrl.slice(0, 200));

  // bdms loads early but single-spa / lazy-route apps can show 'complete' before
  // it wraps fetch. Retry up to ~5s; if it's still native, server will reject.
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const injection = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: bytedanceFetchInMain,
        args: [cleanUrl],
      });
      if (injection.length === 0) return { ok: false, error: 'executeScript returned 0 frames' };
      const result = injection[0].result as
        | { base64?: string; error?: string; bdmsLoaded?: boolean }
        | undefined;
      if (!result) return { ok: false, error: 'MAIN-world fetch returned no result' };
      if (result.bdmsLoaded === false) {
        console.log('[api-replay] bdms not yet wrapping fetch, retry', attempt + 1);
        await new Promise(r => setTimeout(r, 500));
        continue;
      }
      if (result.error) return { ok: false, error: result.error };
      if (!result.base64) return { ok: false, error: 'no base64 in MAIN-world result' };
      return {
        ok: true,
        base64: result.base64,
        suggestedFilename: chain.downloadFilename || 'export.xlsx',
      };
    } catch (e) {
      return { ok: false, error: 'MAIN-world fetch threw: ' + (e as Error).message };
    }
  }
  return { ok: false, error: 'bdms never wrapped fetch (10×500ms retries)' };
}

// Runs in MAIN world. Cannot use TS types or closure vars.
function bytedanceFetchInMain(url: string): Promise<{ base64?: string; error?: string; bdmsLoaded?: boolean }> {
  return (async () => {
    // If fetch is still native, bdms hasn't installed its wrapper yet —
    // signal caller to retry. (Empirically bdms.init runs in the first few
    // hundred ms after document load.)
    if (/\[native code\]/.test(fetch.toString())) {
      return { bdmsLoaded: false };
    }
    try {
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) return { error: 'HTTP ' + resp.status };
      const blob = await resp.blob();
      if (blob.size === 0) return { error: 'empty blob from server' };
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      // xlsx is a ZIP → starts with PK\x03\x04. Bytedance returns content-type
      // text/plain even for binary xlsx, so the magic-byte check is the only
      // reliable way to distinguish file vs JSON error page.
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4B) {
        let preview = '';
        try { preview = await blob.text(); } catch {}
        return { error: 'expected xlsx (PK header) but got non-binary: ' + preview.slice(0, 300) };
      }
      let binary = '';
      const chunk = 8192;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.slice(i, i + chunk)));
      }
      return { base64: btoa(binary) };
    } catch (e) {
      return { error: 'fetch error: ' + ((e as Error)?.message || String(e)) };
    }
  })();
}
