// 调度健康度：从 scripts.runs[] + SW 启动时间推导"这个定时是不是真的跑了"。
// 不引入新的数据收集——纯函数推导，给 popup 用。
//
// 检测窗口：过去 7 天每天 1 次的 daily schedule。如果当天 timeOfDay 已过去 30 分钟
// 而 runs[] 在 ±30min 窗口里没记录 → 视为"漏跑"。
//
// 30min 容差的原因：chrome.alarms 在 SW idle 时被延迟、用户手动调度也算入计数、
// 网络慢时下载完成时间会晚——±30min 足够吸收正常抖动，又不至于把"昨天 7:30 漏跑"
// 跟"今天 7:30 跑了"混在一起。

import type { Script } from './types';

const WINDOW_MS = 30 * 60_000;
const LOOKBACK_DAYS = 7;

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
      // 当前时间还没到这次预期时间 + 30min 容差 → 不算漏跑（说不定还没该跑）
      if (now < expectedAt + WINDOW_MS) continue;

      // 录制时间晚于预期时间 → 这次预期那时候脚本根本不存在
      if (s.createdAt > expectedAt) continue;

      // 找有没有在 ±30min 窗口里的 run
      const matchingRun = s.runs.find(r =>
        Math.abs(r.startedAt - expectedAt) <= WINDOW_MS
      );

      if (matchingRun) {
        // 跑了——成功或失败都不算"漏跑"
        continue;
      }

      // 没跑——判断原因
      let reason: MissedFire['reason'] = 'no_trace';
      let failureError: string | undefined;

      // SW 当时不在（启动时间晚于预期 + 容差）→ Chrome / Mac 当时是关的
      if (swStartedAt !== null && swStartedAt > expectedAt + WINDOW_MS) {
        reason = 'sw_was_down';
      } else {
        // SW 在，但没记录——可能 alarm 触发但跑挂了（极少见）。
        // 查 ±2h 内是否有失败的 run，若有归类为 attempted_failed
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
