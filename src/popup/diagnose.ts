import type { Script, ApiChain, CapturedRequest } from '../shared/types';
import {
  hasRequestBoundSignHeaders,
  isBytedanceSignedUrl,
  hasBytedanceSignQueryParams,
} from '../shared/signing';
import { computeDateMode } from '../shared/date-mode';
import { willRunApi } from '../shared/api-verified-hosts';
import { chainUsesFrozenSignedUrl } from '../shared/frozen-url';

export type DiagnosisLevel = 'success' | 'warning' | 'error';

export interface Diagnosis {
  level: DiagnosisLevel;
  title: string;
  bullets: string[];
}

/**
 * Tell the user upfront whether AI can call this script and what's missing.
 * Pure function — no side effects, called every render.
 */
export function diagnoseScript(script: Script, apiReplayEnabled: boolean): Diagnosis {
  const bullets: string[] = [];

  // No apiChains at all → script is v0.1-era (click replay only). AI can't call it.
  if (!script.apiChains?.length) {
    return {
      level: 'error',
      title: 'AI 调不通——本次录制没捕获到下载链路',
      bullets: [
        '原因可能：录制期间没真正下载文件 / 平台用 WebSocket / 都在前端拼装',
        '建议：重录一次，操作要走到"文件下到本地"那一步为止',
      ],
    };
  }

  let level: DiagnosisLevel = 'success';

  // 日期能力：唯一源头是 computeDateMode 的四态——前端绝不再自己乐观。
  // 「检测到日期字段」≠「能按日期导出」：很多平台抓到了字段、重放却被反爬/异步
  // 导出拦下给旧数据（compass 就是）。所以只有 flexible（真用 API 按日期跑通过）
  // 才亮绿;unknown/fixed 一律诚实降级成 warning，把用户往能跑通的路上引。
  const dateMode = computeDateMode(script);
  const willApi = willRunApi(script, apiReplayEnabled);
  // 走 click 且非滚动 = 实质固定：日期参数是死的（靠重放点击），导的是录制那天。
  // 含被手动锁成 click 的 flexible 脚本、走 click 的 unknown。
  const clickOnlyFixed = !willApi && dateMode !== 'rolling';
  if (dateMode === 'rolling') {
    bullets.push('定时跑自动滚到昨天，无需设日期。');
  } else if (clickOnlyFixed) {
    bullets.push('导的是录制那天、换不了。要每天滚 → 重录时点页面「昨天」按钮。');
    if (level === 'success') level = 'warning';
  } else if (dateMode === 'flexible') {
    bullets.push('AI 调用时传哪天就拉哪天。');
  } else if (dateMode === 'unknown') {
    bullets.push('还没验证。跑一次确认；拿到旧数据 → 改点「昨天」按钮重录。');
    if (level === 'success') level = 'warning';
  } else { // fixed && 会走 API
    bullets.push('导的是录制那天、换不了。每天滚 → 点「昨天」按钮；任意日期 → 日历手选，重录。');
    if (level === 'success') level = 'warning';
  }

  // 没有 submit = api-replay 走单步分支，直接重发录制当天那个 chain.final.url
  // （polls 全被无视）。这时脚本会不会烂掉，看那个 URL 靠什么鉴权：
  //   - 云存储签名地址（Signature/Expires/OSSAccessKeyId…）→ 自带有效期，过期必死，
  //     cookie 也救不回来 = 结构上注定失败（2026-08-04 生产 9 条：sycm reportId 链、
  //     alimama OSS Expires=2026-06-10 链，两个都栽这儿）。
  //   - 靠 cookie 的普通 URL → 明天照样能下（抖店 / 小红书创作者中心那类单步 GET），
  //     不能因为"有 poll 没 submit"就报警——那些 poll 本来就多是误判。
  // 所以判据 = 无 submit 且（原有的 task_id / task 路径信号 或 final 是签名地址）。
  // 原有信号保留，避免把它已经罩住的形态漏掉。
  const missedSubmit = script.apiChains.filter(c =>
    !c.submit && (
      c.polls.some(p => /task_id=|\/task\//i.test(p.url))
      || chainUsesFrozenSignedUrl(c)
    )
  );
  if (missedSubmit.length > 0) {
    bullets.push(
      '⚠️ 存的是录制当天的临时下载链接（已经或很快会失效）——重录一次，从点「生成报表」那一步开始录'
    );
    level = 'error';
  }

  // blob: URL final means xlsx was assembled client-side from JSON data (微信小店 case).
  // The blob lives in the recording tab's memory and dies with it — can't be re-fetched.
  // API replay will fail with ERR_FAILED next time. Flag as unrecoverable.
  const blobFinals = script.apiChains.filter(c => c.final?.url?.startsWith('blob:'));
  if (blobFinals.length > 0) {
    bullets.push(
      '⚠️ 这个平台的报表是浏览器现场拼出来的，没有真实下载链接'
    );
    bullets.push(
      '已自动改用"模拟点击"方式重放（每天让浏览器自己点导出按钮），无需操作'
    );
    if (level === 'success') level = 'warning';
  }

  // Low confidence is actionable (user needs to re-record) — keep warning.
  // Medium confidence is informational only — drop from default view; the per-chain
  // confidence pill in "捕获的 API 链路" carries the same info for debugging.
  const lowConf = script.apiChains.filter(c => c.confidence === 'low');
  if (lowConf.length > 0) {
    bullets.push(
      `⚠️ ${lowConf.length} 条下载链路不完整，重放可能不稳——建议重录`
    );
    if (level === 'success') level = 'warning';
  }

  // Signature detection: warn only for platforms we DON'T auto-refresh.
  // Handled chains (xhs _webmsxyw, 字节系 bdms) stay silent — successful runs
  // are the user-visible signal that signing works.
  const xhsHandled = script.apiChains.filter(c => {
    const reqs = [c.submit, c.final, ...c.polls].filter(Boolean) as CapturedRequest[];
    return reqs.some(r => hasRequestBoundSignHeaders(r));
  });
  const bdmsHandled = script.apiChains.filter(c =>
    !c.submit && c.final && isBytedanceSignedUrl(c.final.url) && hasBytedanceSignQueryParams(c.final.url)
  );
  const remainingChains = script.apiChains.filter(c =>
    !xhsHandled.includes(c) && !bdmsHandled.includes(c)
  );
  const signWarnings = detectSignatures(remainingChains);
  if (signWarnings.length > 0) {
    for (const w of signWarnings) bullets.push(`⚠️ ${w}`);
    if (level === 'success') level = 'warning';
  }

  // 标题 = 这条脚本真实能干什么（跟 dateMode 一致）。链路硬伤(error)优先。
  const title =
    level === 'error' ? 'AI 可能调不通——见下方'
      : dateMode === 'rolling' ? '✓ 每天自动拉昨天'
        : clickOnlyFixed ? '⚠️ 固定日期，换日期需重录'
          : dateMode === 'flexible' ? '✓ 可按任意日期导出'
            : dateMode === 'unknown' ? '⚠️ 日期能力待验证——先跑一次'
              : '⚠️ 固定日期，换日期需重录';

  return { level, title, bullets };
}

// Signature fields detectSignatures warns about. xhs (_webmsxyw) and 字节系 (bdms)
// chains are filtered out before reaching this function, so their fields don't
// appear here — only fields from platforms we DON'T auto-refresh yet.
const SIGNATURE_FIELDS_URL = [
  '_signature', 'signature', 'sign',
  'mtop_sign', 'm_h5_tk', 'm_h5_tk_enc',
];
const SIGNATURE_FIELDS_HEADER = [
  'x-mtop-sign', 'mtop_sign',
  'x-csrf-token', 'x-sign', 'x-signature',
];

/** Scan URLs AND request headers for signature/anti-bot fields. Recording-day
 *  values become stale (timestamps, hash bound to URL+body) and the server
 *  rejects when AI later changes params. Flag upfront. */
function detectSignatures(chains: ApiChain[]): string[] {
  const found = new Set<string>();

  for (const chain of chains) {
    const reqs = [chain.submit, chain.final, ...chain.polls].filter(Boolean);
    for (const r of reqs) {
      if (!r) continue;

      // URL query string fields
      try {
        const u = new URL(r.url);
        for (const field of SIGNATURE_FIELDS_URL) {
          if (u.searchParams.has(field)) found.add(field);
        }
      } catch {}

      // Request headers
      if (r.requestHeaders) {
        for (const h of r.requestHeaders) {
          const name = h.name.toLowerCase();
          if (SIGNATURE_FIELDS_HEADER.includes(name)) found.add(name);
        }
      }
    }
  }

  if (found.size === 0) return [];
  return [
    '请求里带了平台的临时安全签名——这签名跟录制那一天绑死的，AI 之后再用会被平台拒绝。建议重录',
  ];
}
