import type { Script, ApiChain, CapturedRequest } from '../shared/types';
import {
  hasRequestBoundSignHeaders,
  isBytedanceSignedUrl,
  hasBytedanceSignQueryParams,
} from '../shared/signing';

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
export function diagnoseScript(script: Script): Diagnosis {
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

  // Param detection result
  if (!script.apiParams?.length) {
    bullets.push(
      '⚠️ 没检测到日期参数——AI 调用只能跑录制时的固定条件（适合每天/每周跑相同条件的定时任务）'
    );
    if (level === 'success') level = 'warning';
  } else {
    const names = script.apiParams.map(p => p.name).join('、');
    bullets.push(`✓ 检测到 ${script.apiParams.length} 个可调参数：${names}`);
  }

  // Chain confidence
  const lowConf = script.apiChains.filter(c => c.confidence === 'low');
  const medConf = script.apiChains.filter(c => c.confidence === 'medium');
  if (lowConf.length > 0) {
    bullets.push(
      `⚠️ ${lowConf.length} 条链路 confidence=low（缺少 submit 或 poll 结构），重放可能不稳`
    );
    if (level === 'success') level = 'warning';
  } else if (medConf.length > 0) {
    bullets.push(
      `${medConf.length} 条链路 confidence=medium——单步同步下载或链路推断不完整，多数情况可用`
    );
  }

  // Signature detection
  //   - chains we auto-refresh per replay (xhs _webmsxyw, 字节系 bdms): positive note
  //   - everything else (unhandled signature fields): warn
  const xhsHandled = script.apiChains.filter(c => {
    const reqs = [c.submit, c.final, ...c.polls].filter(Boolean) as CapturedRequest[];
    return reqs.some(r => hasRequestBoundSignHeaders(r));
  });
  if (xhsHandled.length > 0) {
    bullets.push('✓ 小红书签名（x-s / x-t）通过 _webmsxyw 自动刷新');
  }
  const bdmsHandled = script.apiChains.filter(c =>
    !c.submit && c.final && isBytedanceSignedUrl(c.final.url) && hasBytedanceSignQueryParams(c.final.url)
  );
  if (bdmsHandled.length > 0) {
    bullets.push('✓ 字节系签名（a_bogus / msToken）通过 bdms 自动刷新');
  }
  const remainingChains = script.apiChains.filter(c =>
    !xhsHandled.includes(c) && !bdmsHandled.includes(c)
  );
  const signWarnings = detectSignatures(remainingChains);
  if (signWarnings.length > 0) {
    for (const w of signWarnings) bullets.push(`⚠️ ${w}`);
    if (level === 'success') level = 'warning';
  }

  const title =
    level === 'success' ? '✓ AI 可调用'
      : level === 'warning' ? 'AI 可调用（有警告）'
        : 'AI 可能调不通';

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
  const list = Array.from(found).join('、');
  return [
    `请求里含签名字段 [${list}]——签名是录制日算的，AI 调用大概率会被服务器拒（"-10086 / 签名错误" 之类）`,
  ];
}
