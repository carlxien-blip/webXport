// 「这条脚本到底能不能调日期」推导逻辑。
//
// 用户角度：
//   - 「可调日期」= AI 传 begin_date / end_date 真的能拉到那天的数据
//   - 「固定日期」= 不管 AI 传什么，跑出来的数据都是录制时选的范围
//
// 技术角度：
//   - API replay 跑成功 → 可调（参数化 fetch）
//   - click replay 跑成功（包括 API 失败后 fallback） → 不可调（点击序列固化）
//   - 没成功过 → unknown（默认按 不可调 处理，但 UI 提示「先跑一次自动检测」）
//
// 数据来源：script.runs[]（按时间倒序），看最近 5 次内有没有 mode='api' 的成功 run。

import type { Script } from './types';

export type DateMode = 'flexible' | 'fixed' | 'unknown';

/** 默认看最近多少次 run 决定 mode——5 次缓冲掉单次偶发失败/成功 */
const LOOKBACK = 5;

export function computeDateMode(script: Script): DateMode {
  // 没 apiParams = 脚本根本没识别出日期字段，固定日期
  if (!script.apiParams || script.apiParams.length === 0) return 'fixed';

  const runs = script.runs ?? [];
  if (runs.length === 0) return 'unknown';

  // 最近 5 次（runs 按时间倒序：[0] 最新）
  const recent = runs.slice(0, LOOKBACK);
  const successRuns = recent.filter(r => r.status === 'success');
  if (successRuns.length === 0) return 'unknown';

  // 最近的成功 run 用 'api' → flexible；'click' / 'click_fallback' → fixed
  const lastSuccess = successRuns[0];
  if (lastSuccess.mode === 'api') return 'flexible';
  if (lastSuccess.mode === 'click' || lastSuccess.mode === 'click_fallback') return 'fixed';
  // 老 run 没 mode 字段——按 'unknown' 处理，避免误判
  return 'unknown';
}

/** 给 popup 显示用的标签 + tooltip。 */
export function dateModeLabel(mode: DateMode): { text: string; tooltip: string; color: 'green' | 'amber' | 'neutral' } {
  switch (mode) {
    case 'flexible':
      return {
        text: '可调日期',
        tooltip: 'AI 通过 MCP 调用时可以传任意日期范围，拉到的就是那天的数据',
        color: 'green',
      };
    case 'fixed':
      return {
        text: '固定日期',
        tooltip: '只能跑录制时选的日期范围；AI 传参数没用。常见于反爬硬的平台（淘宝 / 天猫等）',
        color: 'amber',
      };
    case 'unknown':
      return {
        text: '未检测',
        tooltip: '还没跑过——跑一次后会自动判定支不支持调日期',
        color: 'neutral',
      };
  }
}
