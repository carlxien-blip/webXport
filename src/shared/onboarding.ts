/** 新用户引导用的 storage key。跨上下文共用（background 写 / content 读），
 *  literal 抄两遍 = 拼错了没人发现、录制引导卡永远不消失，所以住这一个家。
 *  命名对齐 popup OnboardingCard 里的 `webxport.onboarding.dismissed`。 */

import { matchRecipe, supportText, RECIPES_COLLECTED_NOTE, type RecipeHit } from './recipes';

/** background 的 endRecording 存脚本成功时写 true；页面浮窗读它决定要不要展开成引导卡。 */
export const FIRST_RECORD_DONE_KEY = 'webxport.onboarding.firstRecordDone';

/** 首次录制时页面上那张引导卡的正文。纯数据，好在测试里逐字核。 */
export interface GuideContent {
  /** 第一段。认得平台就说他开着的是哪个后台。 */
  lead: string;
  /** 别人在这个页面上走过的步骤。认不出平台时是空数组。 */
  steps: string[];
  /** 步骤下面那行小字。没有就是空串。 */
  note: string;
  /** 接下来让他做什么，一条一行。 */
  todo: string[];
  /** 这几步是哪天的数据。没摆步骤时是空串 —— 没数据可标。 */
  source: string;
}

/** 走完这一遍之后收尾都一样：回到卡上点「完成」。 */
const FINISH_LINE = '文件下来了，回到这张卡点「完成」';

/** 认得平台时的收尾两条。别人的路只是参考，他自己的做法才是要录下来的那条。 */
const FOLLOW_YOUR_OWN = [
  '照你自己平时的做法走，上面那条是别人走过的路，不用照着点',
  FINISH_LINE,
];

/**
 * 引导卡说什么，由他站在哪个页面上决定（2026-08-17 Carl 提：「我以为我们会对这个平台做适配」）。
 *
 * 三层跟着 `matchRecipe` 走，不另起一套匹配：
 * - 这个页面有配方 → 直接把别人走过的真实步骤摆出来。
 * - 认得这个后台但页面没配方 → 说平台级的收尾动作。
 * - 认不出来 → 通用说法。**这层的词必须对所有人成立** —— 用小红书创作服务平台的人
 *   没有店铺，用飞书、Google Analytics 的人也没有，所以不写店铺 / 商品 / 订单 / 卖家。
 */
export function buildGuide(hit: RecipeHit | null): GuideContent {
  if (hit?.kind === 'page') {
    const r = hit.recipe;
    return {
      lead: `你开着的是${r.platform}的${r.page}，${supportText(r)}。`,
      steps: r.variants[0].steps,
      note: r.tip ?? '',
      todo: FOLLOW_YOUR_OWN,
      source: RECIPES_COLLECTED_NOTE,
    };
  }

  if (hit?.kind === 'platform') {
    const g = hit.gesture;
    return {
      lead: `你开着的是${g.platform}，${g.headline}。`,
      steps: g.steps,
      note: g.note,
      todo: FOLLOW_YOUR_OWN,
      source: RECIPES_COLLECTED_NOTE,
    };
  }

  return {
    lead: '接下来在这个页面上，按你平时导这份数据的做法走一遍，webXport 把这一遍记下来。',
    steps: [],
    note: '',
    todo: ['该点的菜单、该选的筛选条件，照平时点', '选好日期范围，点导出或者下载', FINISH_LINE],
    source: '',
  };
}

/** 页面浮窗直接拿当前地址调它。content script 读 `location.href` 就够，不用 chrome.tabs。 */
export function buildGuideForUrl(rawUrl: string | undefined | null): GuideContent {
  return buildGuide(matchRecipe(rawUrl));
}
