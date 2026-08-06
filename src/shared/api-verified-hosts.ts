// 已验证可走 API replay 的平台域名（见 decisions.md ADR-006 + replay-routing-plan.md）。
//
// 默认重放路径「平台感知」：这些平台 → API（秒级 + AI 任意日期）；其余新平台
// → click（重放录制动作、第一次就成、建立信任）。
//
// 名单**服务器下发**（`/api/replay-routing`：种子 ∪ 自动算的"14 天内 ≥2 用户 API 成功过"
// 的 host）。扩展启动/popup 打开时从 storage 缓存读、background 定时 fetch 刷新。
// 这里的 SEED_* 是**兜底**：离线 / 首次 / 拉取失败时用，保证现有能跑的平台不回归。

import type { Script } from './types';

/** localStorage / chrome.storage 缓存键。 */
export const API_ROUTING_STORAGE_KEY = 'webxport.apiRouting.v1';

// 人工验证过的种子域名（按后缀匹配）。服务器名单拉到后会覆盖（自动名单含这些）。
const SEED_API_DOMAINS = [
  'xiaohongshu.com',
  'taobao.com',
  'tmall.com',
  'alimama.com',
  'jinritemai.com',
  'jd.com',
  'bigseller.com',
  // 1688 生意参谋（sycm.1688.com / work.1688.com）：一步直下 GET，日期在 query
  // （dateRange=begin|end + 耦合的 dateType），无 submit / 无 poll、无签名 TTL，
  // 靠 cookie 鉴权 —— API replay 是它最稳的路。⚠️ 运行时名单由服务器
  // `/api/replay-routing` 下发并**整体覆盖**这里的种子，服务器名单没加之前，
  // 本条只在离线 / 首次 / 拉取失败时兜底生效。
  '1688.com',
];

// 路径级排除：已验证域名下、确认 API 跑不通的报表（覆盖域名匹配）。
// compass 视频导出：接口不认 URL 日期 + 日期选择器靠悬浮弹出（recorder 不录 hover）。
const SEED_EXCLUDED_RE = [/^compass\.jinritemai\.com\/shop\/video\//i];

// 运行时名单：默认 = 种子；applyApiRouting() 用服务器下发的覆盖。
let runtimeDomains: string[] = [...SEED_API_DOMAINS];
let runtimeExcluded: RegExp[] = [...SEED_EXCLUDED_RE];

/** 用服务器下发的名单覆盖运行时。纯函数（无 chrome），可单测。
 *  空/无效 → 保留当前（不把好平台清空）。 */
export function applyApiRouting(domains?: string[], excludePaths?: string[]): void {
  if (domains && domains.length) runtimeDomains = [...domains];
  if (excludePaths) {
    const compiled = excludePaths
      .map((p) => {
        try { return new RegExp(p, 'i'); } catch { return null; }
      })
      .filter((r): r is RegExp => r !== null);
    if (compiled.length) runtimeExcluded = compiled;
  }
}

/** 从 storage 缓存读名单并应用——popup mount / background 启动时调。不抛。
 *  （chrome 仅在函数体内引用，vitest 里不调用就不碰 chrome。） */
export async function loadApiRoutingFromStorage(): Promise<void> {
  try {
    const out = await chrome.storage.local.get(API_ROUTING_STORAGE_KEY);
    const cached = out[API_ROUTING_STORAGE_KEY] as
      | { apiDomains?: string[]; excludePaths?: string[] }
      | undefined;
    if (cached) applyApiRouting(cached.apiDomains, cached.excludePaths);
  } catch {
    // 没缓存 / storage 失效 → 用种子兜底
  }
}

export function isApiVerifiedHost(url: string): boolean {
  let host: string;
  let hostPath: string;
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    hostPath = host + u.pathname;
  } catch {
    return false;
  }
  if (runtimeExcluded.some((re) => re.test(hostPath))) return false;
  return runtimeDomains.some((d) => host === d || host.endsWith('.' + d));
}

/** 这条脚本这次会不会走 API replay——重放路由的**唯一来源**，background（runner）
 *  和 popup（日期显示门控）都用它，避免两边逻辑漂移。
 *  规则同 ADR-006：全局闸开 且（已验证平台 / 有 API 成功史 / 显式选 api）且 没强制 click。 */
export function willRunApi(script: Script, apiReplayEnabled: boolean): boolean {
  if (!apiReplayEnabled) return false;
  const mode = script.replayMode ?? 'auto';
  if (mode === 'click') return false;
  if (mode === 'api') return true;
  return (
    isApiVerifiedHost(script.targetUrl) ||
    script.runs.some((r) => r.mode === 'api' && r.status === 'success')
  );
}
