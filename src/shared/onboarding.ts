/** 新用户引导用的 storage key。跨上下文共用(background 写 / content 读),
 *  literal 抄两遍 = 拼错了没人发现、录制引导卡永远不消失,所以住这一个家。
 *  命名对齐 popup OnboardingCard 里的 `webxport.onboarding.dismissed`。 */

/** background 的 endRecording 存脚本成功时写 true;页面浮窗读它决定要不要展开成引导卡。 */
export const FIRST_RECORD_DONE_KEY = 'webxport.onboarding.firstRecordDone';
