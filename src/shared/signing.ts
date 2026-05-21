// Centralized signature header detection — shared by background's runner and
// api-replay so that adding a new signing platform (mtop, a_bogus, etc.) only
// requires editing this file.
//
// Note: code that runs inside inTabReplay (chrome.scripting.executeScript) can't
// import this module — that function is serialized and run in the tab. Those
// callers duplicate the literal list inline with a comment pointing back here.

import type { CapturedRequest } from './types';

/** Lowercased header names whose VALUE is bound to URL+timestamp by小红书's
 *  _webmsxyw signer. Must be refreshed pre-replay or server rejects with HTML err page. */
export const XHS_SIGN_HEADERS = ['x-s', 'x-t'];

/** Hosts where _webmsxyw is loaded into the page (创作者中心 / 千帆 / 聚光 / 蒲公英 etc).
 *  All sit under *.xiaohongshu.com. Off-domain pages don't have the signer — calling it
 *  there wastes 7.5s on retries (see issue: 万相台/阿里妈妈 also send `x-t`). */
const XHS_SIGNED_HOST_RE = /(?:^|\.)xiaohongshu\.com$/i;

export function isXhsSignedUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return XHS_SIGNED_HOST_RE.test(new URL(url).host);
  } catch {
    return false;
  }
}

/** True iff this request needs an xhs _webmsxyw refresh before replay.
 *  Both conditions required: host is xiaohongshu.com AND captured headers
 *  include x-s/x-t. The host check is what prevents firing on alimama / etc
 *  that happen to send their own x-t timestamp header. */
export function hasRequestBoundSignHeaders(req: CapturedRequest | undefined): boolean {
  if (!req?.requestHeaders) return false;
  if (!isXhsSignedUrl(req.url)) return false;
  return req.requestHeaders.some(h => XHS_SIGN_HEADERS.includes(h.name.toLowerCase()));
}

// ─────────────────────────────────────────────────────────────────────
// 字节系（抖店罗盘 / 抖音 / 巨量百应 / 千川）
//
// bdms (ByteDance Mobile Security) wraps window.fetch + XHR.open in the page,
// auto-injecting a_bogus / msToken / verifyFp / fp into outgoing URLs.
// To replay: strip the captured (stale) values, MAIN-world fetch the clean URL,
// let bdms re-add fresh values for the (post-param-substitution) URL.
// ─────────────────────────────────────────────────────────────────────

/** Hosts where bdms is loaded and wraps fetch. */
const BYTEDANCE_SIGNED_HOST_RE = /(?:^|\.)(jinritemai|douyin|bytedance|toutiao)\.com$/i;

/** URL query parameters bdms generates per-request. We strip these so bdms
 *  re-computes them for the substituted URL. */
export const BYTEDANCE_SIGN_QUERY_PARAMS = [
  'a_bogus', 'msToken', 'verifyFp', 'fp', '_lid',
];

export function isBytedanceSignedUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return BYTEDANCE_SIGNED_HOST_RE.test(new URL(url).host);
  } catch {
    return false;
  }
}

/** Returns true iff URL's query string includes any of bdms's signature params. */
export function hasBytedanceSignQueryParams(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const params = new URL(url).searchParams;
    return BYTEDANCE_SIGN_QUERY_PARAMS.some(p => params.has(p));
  } catch {
    return false;
  }
}
