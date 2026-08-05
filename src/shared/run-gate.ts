/** 「点了立即运行，但后台正忙」这一闸的判定。
 *
 *  单独抽出来的唯一理由：这段判定是 2026-08-04 并发队列修复的**用户可见面**，
 *  必须能单测。UI 侧只负责把 message 丢给 confirm、按返回值决定跑不跑。
 *
 *  两种「忙」要分开对待，别用同一套话术：
 *    ① 忙的是**别的**脚本 —— 排队是用户真正想要的。他的意图是「这份数据要导出来」，
 *       不是「现在这一秒必须开始」。说清楚会排在后面、跑完自动接着跑，让他自己拍。
 *    ② 忙的就是**这个**脚本本身 —— 大概率是误操作：用户看着不动、以为坏了，又点了一下
 *       （正是这次修复要治的病根）。这次排上去不会更快，只会跑完再原样跑一遍、多出一份
 *       重复文件，还多打一遍平台接口。所以话术要反过来：先把正确做法（等横幅）摆在前面，
 *       「真要再跑一遍」才是例外。
 *
 *  为什么②不做硬拒绝：硬拒绝 = 用户点了没反应，那是**同一种伤害换个样子**，正好是病根本身；
 *  而且改完日期参数想立刻重跑一次是真实需求，不该一刀切。所以取「劝退式 confirm」——
 *  默认引导取消，但坚持得了。
 */

import type { RunState } from './messages';

export type RunGateDecision =
  /** 直接跑，不打扰用户。 */
  | { kind: 'go' }
  /** 弹 confirm；用户点确定才跑，点取消就当没点过（不留任何状态）。 */
  | { kind: 'confirm'; reason: 'queue-behind-other' | 'duplicate-same-script'; message: string };

export function decideRunClick(run: RunState, scriptId: string): RunGateDecision {
  if (!run.running) return { kind: 'go' };

  if (run.scriptId === scriptId) {
    return {
      kind: 'confirm',
      reason: 'duplicate-same-script',
      message:
        `「${run.scriptName}」现在正在跑，进度看上面那条蓝色横幅。\n\n` +
        `再点一次不会让它更快，只会等它跑完再原样跑一遍——多出一份重复的文件。\n\n` +
        `要看这次的结果，点「取消」等横幅跑完。真要再跑一遍才点「确定」。`,
    };
  }

  return {
    kind: 'confirm',
    reason: 'queue-behind-other',
    message:
      `「${run.scriptName}」正在运行中${run.queued > 0 ? `，后面还排着 ${run.queued} 个` : ''}。\n\n` +
      `这次会排在它后面，等它跑完自动接着跑（不用你再点一次）。\n\n` +
      `要排队吗？`,
  };
}
