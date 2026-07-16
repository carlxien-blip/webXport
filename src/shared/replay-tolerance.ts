// Click replay 收尾容错策略。两件事，一个动机：慢异步导出平台（淘宝星河 adstar）
// 把「run 判死太早」的三张脸修掉两张（第三张 = api-replay poll 预算，在 api-replay.ts）。
//
//  1. isTolerableTrailingFailure —— 尾部「关弹窗」类装饰性步骤超时 ≠ run 失败。
//     栽点（2026-07-16 淘宝星河 5 连报之一）：13 步脚本前 12 步全过、导出已触发，
//     最后一步等 `button.mux-modal-close` 30s 超时 → step-failed → cancelDrain →
//     run 判死；50-80s 后真文件到达时 session 已亡（日志「no active session」）。
//     关弹窗失败对拿文件毫无影响，不该整单陪葬。
//
//  2. initialDrainMs —— replay/complete 后等 trailing download 的初始窗口。
//     默认 20s；慢异步导出平台实测文件生成 50s~2min17s（adstar taskstart →
//     filelink 就绪），按 targetUrl host 放宽到 180s。已有下载落地后仍走
//     DRAIN_AFTER_DOWNLOAD_MS(+3s) 快速收尾，所以放宽只影响「还没等到文件」的场景。

import type { Step } from './types';

// ─────────────────────────────────────────────────────────────────────
// 1. 尾部关弹窗步骤容错
// ─────────────────────────────────────────────────────────────────────

/** 「关闭/驳回弹层」类选择器。刻意收窄到主流 UI 库的 close 命名惯例：
 *  mux(mux-modal-close / mux-icon-close)、antd(ant-modal-close)、
 *  element(el-dialog__close)、通用(close-btn / close-icon / icon-close)。
 *  纯 `div.mux-modal`（弹层容器本身）**不算**——等容器出现是业务步骤，失败必须上报。 */
const DISMISS_SELECTOR_RE =
  /(modal|dialog|drawer|popup|overlay)[\w-]*close|close[\w-]*(btn|button|icon|x)\b|icon[\w-]*close/i;

/** 只容错「元素没找到」的超时（replayer.ts waitForElement 的报错串）。
 *  安全守护拒绝 / 不是输入控件 / 用户中止等其他错误一律不容错。 */
const TIMEOUT_ERROR_RE = /超时未找到元素/;

function isDismissClick(step: Step): boolean {
  return step.kind === 'click' && DISMISS_SELECTOR_RE.test(step.selector.css);
}

/** 失败步骤可以被容错跳过（当作 replay 正常收尾、进入 drain），当且仅当：
 *   a. 报错是「超时未找到元素」；
 *   b. 失败步骤本身是「关弹窗」click；
 *   c. 从失败步骤到脚本末尾**全部**是「关弹窗」click 或 wait 步——中途还有真业务
 *      步骤（导出点击、翻页、输入）就绝不容错，否则会把半途而废包装成成功。 */
export function isTolerableTrailingFailure(
  steps: Step[],
  failedIndex: number,
  error: string
): boolean {
  if (!TIMEOUT_ERROR_RE.test(error)) return false;
  if (failedIndex < 0 || failedIndex >= steps.length) return false;
  if (!isDismissClick(steps[failedIndex])) return false;
  for (let i = failedIndex + 1; i < steps.length; i++) {
    const s = steps[i];
    if (s.kind === 'wait') continue;
    if (!isDismissClick(s)) return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────
// 2. drain 初始窗口（平台化）
// ─────────────────────────────────────────────────────────────────────

export const DRAIN_INITIAL_DEFAULT_MS = 20_000;
/** 慢异步导出平台：complete 后文件还要在服务端生成很久才自动落下载。 */
export const DRAIN_INITIAL_SLOW_MS = 180_000;

/** 命中 = 用 DRAIN_INITIAL_SLOW_MS。按 host 全名收窄，别拿 alimama 全家桶开刀——
 *  one.alimama.com（万相台）等站点没有这个「文件生成 2min」的形态。 */
const SLOW_EXPORT_HOSTS: RegExp[] = [
  /(^|\.)adstar\.alimama\.com$/i,
];

export function initialDrainMs(targetUrl: string | undefined): number {
  if (!targetUrl) return DRAIN_INITIAL_DEFAULT_MS;
  try {
    const host = new URL(targetUrl).hostname;
    if (SLOW_EXPORT_HOSTS.some((r) => r.test(host))) return DRAIN_INITIAL_SLOW_MS;
  } catch {
    // targetUrl 不是合法 URL —— 用默认窗口
  }
  return DRAIN_INITIAL_DEFAULT_MS;
}
