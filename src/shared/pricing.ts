// 扩展侧价格文案的**唯一家**（2026-08-10 Carl 立「真相唯一性」：定价只住一个家，
// 别处引用、绝不复制）。popup / license.ts / mcp-bridge 里任何一句提到价格的话，
// 一律从这里 import，不许再各写各的——散着写就必然漏一处，¥49.9 早鸟停售后
// 扩展里漏了四处、活到 0.3.54 才清干净，就是这么来的。
//
// 🔴 人读的定价 canon = `docs/scope.md`「付费墙」节（现行两档 / 早鸟停售 / 分销价）。
//    本文件是**扩展侧代码里的值**；站侧代码里的值住 webxport-site `lib/pricing.ts`。
//    两个仓库互相 import 不了，所以**改价必须三处同步**（scope.md + 本文件 + 站侧）。
//    同仓漂移有测试锁着（test/pricing-single-source.test.ts 对着 scope.md 断言）。
//
// 不在这里的东西：
// - **分销买家折扣价** —— 站侧人工收款口径（金额见 scope.md），扩展界面不出现，
//   别往这儿加；测试断言这个数字不许出现在本文件里。
// - **早鸟 ¥49.9** —— 已停售的历史档，存量 license 照常有效（服务端认，不看文案）。
//   扩展任何界面都不该再出现这个数字。

/** 月付价（数字部分）。改价先改 docs/scope.md，再改这里。 */
export const MONTHLY_PRICE = '29.9';
/** 买断价（数字部分）。 */
export const LIFETIME_PRICE = '199';

/** 紧凑标签：按钮、单行入口用。 */
export const MONTHLY_LABEL = `¥${MONTHLY_PRICE}/月`;
export const LIFETIME_LABEL = `¥${LIFETIME_PRICE} 买断`;

/** 两档并列，紧凑版（按钮 / 报错串）。 */
export const PRICING_SUMMARY = `${MONTHLY_LABEL} 或 ${LIFETIME_LABEL}`;

/** 两档并列，句子里念得顺的版本（说人话 canon：读出声测试）。 */
export const PRICING_SENTENCE = `¥${MONTHLY_PRICE} 一个月，或 ¥${LIFETIME_PRICE} 一次买断`;
