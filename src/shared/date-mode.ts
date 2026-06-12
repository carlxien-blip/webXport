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

// 一条脚本对「日期」的能力，四态：
//   flexible（任意日期）—— API 注入参数生效，AI 能传任意区间。最强。
//   rolling（每天自动）—— 录的是「昨天 / 近N天」这类相对按钮，click 重放每天自动滚动到那个
//                        相对范围。AI 不能指定任意历史日期，但「每天拉昨天」这类日报需求完美覆盖。
//   fixed（固定/死锁）—— 录死了绝对日期（日历格子 / 输入框打的日期），每天只导录制那天。要换
//                        日期只能重录。
//   unknown（未检测）—— 检测到日期字段、但还没 api 成功过，可能可调，先跑一次确认。
export type DateMode = 'flexible' | 'rolling' | 'fixed' | 'unknown';

/** 默认看最近多少次 run 决定 mode——5 次缓冲掉单次偶发失败/成功 */
const LOOKBACK = 5;

/** 相对日期按钮的文字：昨天 / 昨日 / 近7天 / 最近30天 / 近一周 / 本月 / 上周 / 过去7天 等。
 *  点这类按钮录的脚本，click 重放每天会点当天的「昨天」→ 自动滚动，无需 API。 */
const RELATIVE_DATE_BUTTON = /(昨[天日]|今[天日]|前[天日]|近\s*\d+\s*[天日周月]|最近\s*\d+\s*[天日周月]|近一?[天周月]|过去\s*\d+\s*[天日]|本[周月]|上[周月])/;

/** 录制步骤里点过「昨天 / 近N天」这类相对日期按钮吗？文字短 + 命中关键词才算，
 *  避免长 tooltip 里恰好含「昨天」误判。 */
export function hasRelativeDateButton(script: Script): boolean {
  for (const s of script.steps ?? []) {
    if (s.kind !== 'click') continue;
    const t = (s.selector.textContent ?? '').trim();
    if (t.length > 0 && t.length <= 10 && RELATIVE_DATE_BUTTON.test(t)) return true;
  }
  return false;
}

/** 天猫生意参谋「自定义取数」用「昨天」按钮录的报表，createReport body 带 isAutoUpdate:"1"
 *  （或 autoUpdateCycle）——平台锁死成自动更新、永远导昨天、无视传入的 startDate。
 *  这种即便 API replay 成功也**不是**「可调日期」：传任意日期会拿到昨天的数据、却被按
 *  请求日期命名 → 名字对数据错的假成功。识别出来 → 当 fixed 处理 + 运行时拦非昨天请求。 */
export function isSycmAutoUpdateLocked(script: Script): boolean {
  for (const ch of script.apiChains ?? []) {
    const url = ch.submit?.url ?? '';
    if (!/sycm\.taobao\.com\/.*\/createReport/.test(url)) continue;
    const body = ch.submit?.bodyText;
    if (!body) continue;
    try {
      const b = JSON.parse(body) as Record<string, unknown>;
      if (b.isAutoUpdate === '1' || b.isAutoUpdate === 1 || 'autoUpdateCycle' in b) return true;
    } catch {
      // body 不是 JSON——跳过
    }
  }
  return false;
}

export function computeDateMode(script: Script): DateMode {
  // 天猫自动更新模式：即便 API 跑成功也只导「昨天」、无视传入日期——是 rolling 不是 flexible
  // （必须最先判：否则下面的 api 成功 run 会把它误标成 flexible 骗 AI）。
  if (isSycmAutoUpdateLocked(script)) return 'rolling';

  const recent = (script.runs ?? []).slice(0, LOOKBACK); // runs 按时间倒序：[0] 最新
  const successRuns = recent.filter(r => r.status === 'success');
  const lastSuccess = successRuns[0];

  // ① 任意日期：API 注入证明生效（最强，优先）。必须真有日期字段才算可调——
  //    无字段的报表即便 api 成功也没参数能传给 AI，标 flexible 是误导。
  if (lastSuccess?.mode === 'api' && script.apiParams?.length) return 'flexible';

  // ② 每天自动：录了「昨天/近N天」相对按钮，click 重放每天自动滚动（静态即可断定，click 必滚）
  if (hasRelativeDateButton(script)) return 'rolling';

  // ③ 没检测到日期字段 → 死锁（连可调的可能都没有）
  if (!script.apiParams?.length) return 'fixed';

  // ④ 有日期字段但还没 api 成功过：
  //    - 从没成功跑过、或最近成功是老 run（无 mode）→ 可能可调，先跑一次确认
  //    - 最近成功走的是 click / click_fallback → API 路已证伪、又没相对按钮 → 死锁
  if (successRuns.length === 0 || lastSuccess.mode === undefined) return 'unknown';
  return 'fixed';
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
    case 'rolling':
      return {
        text: '每天自动',
        tooltip: '录的是「昨天/近N天」按钮，每天跑自动滚动到那个范围。AI 不能指定任意历史日期，但「每天拉昨天」这类需求完美覆盖',
        color: 'green',
      };
    case 'fixed':
      return {
        text: '固定日期',
        tooltip: '录死了某一天，每天只能导那天。要换日期得重录——点「昨天/近N天」按钮（每天滚动）或日历手选（AI 任意调）',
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
