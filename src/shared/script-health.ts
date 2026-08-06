// 脚本健康度：从 runs[] 推导一条脚本"还能跑吗"的状态。
//
// 信号：
//   - lastSuccessAt: 最近一次成功的时间戳，null 表示从未成功过
//   - consecutiveFailures: 从最近一次开始连续失败的次数
//   - lastFailureKind: 最近那次失败的类别（auth_expired / rate_limited / ...）
//
// 健康度等级：
//   green:  最近 3 次全成功 或 上次成功 ≤ 24h 内
//   yellow: 偶发失败但近期有成功（连失 ≤ 2 且最后成功 ≤ 7d）
//   red:    连失 ≥ 3 或 最后成功 > 7d 前 或 从未成功过
//
// 用途：popup ScriptRow 显示彩色圆点；红色脚本主动告警。

import type { Script, RunResult } from './types';

export type FailureKind =
  | 'auth_expired'      // 403 / 401，cookie/session 过期
  | 'rate_limited'      // 429 / "操作频繁" / "请稍后再试"
  | 'platform_changed'  // chain 检测失败 / 字段找不到（平台 UI 改了）
  | 'network'           // 网络 / 超时
  | 'unknown';

export type HealthLevel = 'green' | 'yellow' | 'red' | 'unknown';

export interface ScriptHealth {
  level: HealthLevel;
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  lastFailureKind: FailureKind | null;
  /** 给 popup 显示的一句话状态 */
  summary: string;
}

const DAY_MS = 24 * 60 * 60_000;

/** 判定阈值。集中在一处，方便日后 A/B / 远程调参。 */
const RED_CONSECUTIVE_FAILS = 3;           // 连续失败这么多次 → 红
const RED_DAYS_SINCE_LAST_SUCCESS = 7;     // 上次成功 N 天以前 → 红
const YELLOW_MIN_CONSECUTIVE_FAILS = 1;    // 至少 1 次失败 → 黄（除非 red 优先）

export function computeHealth(script: Script, now: number = Date.now()): ScriptHealth {
  const runs = script.runs ?? [];

  // 从未跑过——可能刚录完，不算红
  if (runs.length === 0) {
    return {
      level: 'unknown',
      lastSuccessAt: null,
      consecutiveFailures: 0,
      lastFailureKind: null,
      summary: '还没跑过',
    };
  }

  // runs 按时间倒序（最新在 [0]）。最近一次成功的时间 + 索引
  let lastSuccessAt: number | null = null;
  let lastSuccessIdx = -1;
  for (let i = 0; i < runs.length; i++) {
    if (runs[i].status === 'success') {
      lastSuccessAt = runs[i].endedAt;
      lastSuccessIdx = i;
      break;
    }
  }

  // 连续失败次数 = 从 [0] 起到第一次 success 之间的非 success 数
  const consecutiveFailures =
    lastSuccessIdx === -1 ? runs.filter(r => r.status !== 'success').length : lastSuccessIdx;

  // 最近那次失败的类别
  const lastFailureRun = runs.find(r => r.status !== 'success');
  const lastFailureKind = lastFailureRun ? classifyFailure(lastFailureRun) : null;

  // 等级判定
  let level: HealthLevel;
  let summary: string;
  if (lastSuccessAt === null) {
    level = 'red';
    summary = `从未成功过，连失 ${consecutiveFailures} 次`;
  } else if (consecutiveFailures === 0) {
    level = 'green';
    summary = '最近运行正常';
  } else if (consecutiveFailures >= RED_CONSECUTIVE_FAILS) {
    level = 'red';
    summary = `连续失败 ${consecutiveFailures} 次`;
  } else if (now - lastSuccessAt > RED_DAYS_SINCE_LAST_SUCCESS * DAY_MS) {
    level = 'red';
    summary = `已超过 ${RED_DAYS_SINCE_LAST_SUCCESS} 天没成功跑过`;
  } else if (consecutiveFailures >= YELLOW_MIN_CONSECUTIVE_FAILS) {
    level = 'yellow';
    summary = `最近 ${consecutiveFailures} 次失败，上次成功 ${formatRelativeAgo(lastSuccessAt, now)}`;
  } else {
    level = 'green';
    summary = '最近运行正常';
  }

  return { level, lastSuccessAt, consecutiveFailures, lastFailureKind, summary };
}

/** 把 RunResult.error 分类。RunResult 没有 HTTP status 字段所以靠 message 匹配。 */
function classifyFailure(run: RunResult): FailureKind {
  if (run.status === 'aborted') return 'unknown';
  const err = (run.error ?? '').toLowerCase();
  if (/\bhttp 4(?:01|03)\b|unauthorized|forbidden/.test(err)) return 'auth_expired';
  if (/操作太过频繁|操作太频繁|too many|rate limit|http 429/.test(err)) return 'rate_limited';
  if (/no chain|chain not found|no submit|找不到.*chain|selector.*not.*found/i.test(err)) return 'platform_changed';
  if (/timeout|network|econnreset|enotfound|fetch (err|failed)/.test(err)) return 'network';
  return 'unknown';
}

/** "3 小时前" / "2 天前" / "刚刚"——给 popup tooltip 用 */
function formatRelativeAgo(ts: number, now: number): string {
  const delta = now - ts;
  if (delta < 60_000) return '刚刚';
  if (delta < 60 * 60_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 24 * 60 * 60_000) return `${Math.floor(delta / (60 * 60_000))} 小时前`;
  return `${Math.floor(delta / (24 * 60 * 60_000))} 天前`;
}

/** 失效类别 → 给用户的修复建议 */
/** 失败卡片底下那句「诊断上报」状态。
 *  🔴 **只有真发出去了才敢说已发回作者**——这句以前只看 reportFailures 开关，
 *  而 click 路径压根没调上报（2026-08-06 实证：那个 1688 用户 17:33 的 click 失败，
 *  生产库里零记录），用户看到的是假的。
 *  `run.reported === undefined` 现在还剩三种（2026-08-06 二修后逐条数过 runner.ts 的
 *  失败落库点，API / click / 排队失败 / 兜底 catch 四处都打标了）：
 *   ① 打标之前存下来的老运行记录；
 *   ② 京准通(jzt)专用流的失败 —— 它**压根没调 reportFailedRun**（洞 A 的第三个实例，
 *      按红线本轮没碰，修它要在 runner.ts jzt 分支补上报）；
 *   ③ scheduler 付费墙拦下时直接写进历史的那条（本来就不该进诊断库）。
 *  ②③ 在这条分支上仍然会说「已发回作者」——**是已知的、剩下的那半句不准**，
 *  修法是给它们也打标（或让 ③ 显式打 false），别改这里的回落。 */
export function diagnosticNotice(run: RunResult, reportingOn: boolean): string {
  if (!reportingOn) return '⚠ 诊断上报关闭中，作者看不到这次失败（设置里可开启）';
  if (run.reported === false) return '⚠ 这次诊断没发出去：1 小时内同样的失败已经报过一次，不重复上报';
  return '✓ 诊断已自动发回作者，会跟进规则修复';
}

export function suggestFix(kind: FailureKind): string {
  switch (kind) {
    case 'auth_expired':
      return '平台的登录态可能过期了，去那个平台重新登录后再试';
    case 'rate_limited':
      return '调用太频繁被平台限流，等 5-10 分钟再试，或降低定时频率';
    case 'platform_changed':
      return '平台 UI / 接口可能改了，建议重录这条脚本';
    case 'network':
      return '网络问题，多半下次就好';
    case 'unknown':
      return '原因不清楚，看脚本详情里完整错误';
  }
}
