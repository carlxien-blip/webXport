// 调度健康度：从 scripts.runs[] + SW 启动时间推导"这个定时是不是真的跑了"。
// 不引入新的数据收集——纯函数推导，给 popup 用。
//
// 匹配规则：本期"应该 7:30 触发" → 接受 [7:30 - 30min, 下一期 7:30 之间] 内任何 run
// 作为"跑过了"。这样陈年延迟（Mac 早晨 8:15 才醒，chrome.alarms 积压触发）不会被
// 误判成"漏跑"。
//
// 边界：
//   - 左边 30min 容差吸收 chrome.alarms 提前触发的少见情况
//   - 右边到"下一期 expectedAt" = 24h 后——任何当天后续 run 都算这一期完成
//
// LOOKBACK 默认 3 天（用户看 popup 不想被 7 天前的事情刷屏）

import type { Script } from './types';

const PRE_WINDOW_MS = 30 * 60_000;   // 允许提前 30min 触发
const POST_WINDOW_MS = 24 * 60 * 60_000;  // 当天剩余时间内的任何 run 都算
const LOOKBACK_DAYS = 3;
/** 当 SW 不在判定也走这套：SW 启动时间晚于"本期 + 容差 1h"才确定 sw_was_down */
const SW_DOWN_TOLERANCE_MS = 60 * 60_000;

export interface MissedFire {
  scriptId: string;
  scriptName: string;
  expectedAt: number;
  /** 'sw_was_down' | 'attempted_failed' | 'no_trace' */
  reason: 'sw_was_down' | 'attempted_failed' | 'no_trace';
  /** attempted_failed 时存最近那次失败的 error 摘要 */
  failureError?: string;
}

/** 主入口：给定脚本列表 + SW 启动时间 + 当前时间，返回过去 LOOKBACK_DAYS 内的所有漏跑。 */
export function detectMissedFires(
  scripts: Script[],
  swStartedAt: number | null,
  now: number = Date.now(),
): MissedFire[] {
  const out: MissedFire[] = [];
  for (const s of scripts) {
    const timeOfDay = s.schedule?.timeOfDay?.trim();
    if (!timeOfDay) continue;
    const m = /^(\d{1,2}):(\d{2})$/.exec(timeOfDay);
    if (!m) continue;
    const hh = +m[1], mm = +m[2];

    for (const expectedAt of expectedFireTimesPastDays(hh, mm, LOOKBACK_DAYS, now)) {
      // 当前时间还没到这次预期时间 + 容差 → 不算漏跑
      if (now < expectedAt + PRE_WINDOW_MS) continue;

      // 录制时间晚于预期时间 → 这次预期那时候脚本根本不存在
      if (s.createdAt > expectedAt) continue;

      // 匹配窗口 [expectedAt - 30min, expectedAt + 24h]：
      // 允许 chrome.alarms 提前触发，也允许 Mac 睡到第二天才唤醒后延迟触发
      const matchingRun = s.runs.find(r =>
        r.startedAt >= expectedAt - PRE_WINDOW_MS &&
        r.startedAt < expectedAt + POST_WINDOW_MS
      );

      if (matchingRun) {
        // 跑了（成功 / 失败 / 延迟跑）——都不算"漏跑"
        continue;
      }

      // 真的没跑——判断原因
      let reason: MissedFire['reason'] = 'no_trace';
      let failureError: string | undefined;

      // SW 启动时间晚于 expectedAt + 1h 容差 → 这一期 Chrome 当时确定没在
      if (swStartedAt !== null && swStartedAt > expectedAt + SW_DOWN_TOLERANCE_MS) {
        reason = 'sw_was_down';
      } else {
        // SW 在，但没记录。看 ±2h 内有没有相关失败 run
        const recentFailure = s.runs.find(r =>
          Math.abs(r.startedAt - expectedAt) <= 2 * 60 * 60_000 &&
          r.status !== 'success'
        );
        if (recentFailure) {
          reason = 'attempted_failed';
          failureError = recentFailure.error?.slice(0, 200);
        }
      }

      out.push({
        scriptId: s.id,
        scriptName: s.name,
        expectedAt,
        reason,
        failureError,
      });
    }
  }
  // 最近的漏跑排前面
  return out.sort((a, b) => b.expectedAt - a.expectedAt);
}

/** 过去 N 天每天 HH:mm 应该触发的时间戳（local time），按时间正序。 */
function expectedFireTimesPastDays(hh: number, mm: number, days: number, now: number): number[] {
  const out: number[] = [];
  const today = new Date(now);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, hh, mm, 0, 0);
    out.push(d.getTime());
  }
  return out;
}

/** popup 显示用：把毫秒时间格式化成 "今天 07:30" / "昨天 07:30" / "5-15 07:30"。 */
export function formatExpectedTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (sameDay(d, today)) return `今天 ${hhmm}`;
  if (sameDay(d, yesterday)) return `昨天 ${hhmm}`;
  return `${d.getMonth() + 1}-${d.getDate()} ${hhmm}`;
}

/** 给 reason 一段人话说明。 */
export function explainReason(r: MissedFire): string {
  switch (r.reason) {
    case 'sw_was_down':
      return 'Chrome / Mac 当时没开';
    case 'attempted_failed':
      return `跑了但失败：${r.failureError || '(无详情)'}`;
    case 'no_trace':
      return '没找到运行记录（可能 alarm 没触发）';
  }
}
