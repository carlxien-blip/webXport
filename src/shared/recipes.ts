// 平台配方 = 「在这个后台页面上，别人是怎么把数据导出来的」。
//
// 数据来源 = `docs/platform-recipes.md`（2026-08-17 从生产库 220 个脚本 / 45 个用户
// 反推出来的 17 条配方）。**这里只收了置信度「高」和「中」的 9 条**，低置信度那 8 条
// （只有 1 个用户录过）Carl 2026-08-17 拍了不展示。改配方先改那份 md 再改这里，
// 两边的用户数 / 运行次数 / 耗时对不上，test/platform-recipes.test.ts 会红。
//
// 🔴 按钮文字原样保留，一个字都别润色 —— `日` `下载` `价格力商品` `立即前往`
// 是平台上真实的按钮文字，改了用户在页面上就找不到。要润色的只是包在外面的说明句。
//
// 🔴 匹配键 = 域名 + 路径 + 井号路由段，**不比整条网址**：
// - 只比整条网址有 17% 误报（生意参谋点「日」会把 dateRange 写进 query，同一个页面
//   看着像换页了）。
// - 只比路径又会漏（万相台用 `#!/` 井号路由，不比井号会把好几个报表页并成一个
//   `/index.html`）。
//
// 🔴 没有一条配方被重新执行验证过 —— 全是从历史运行数据反推的。所以界面上说的是
// 「有几个人这么导过」，不是「你照着点就能导出来」。

/**
 * 这批配方是哪天从生产库反推出来的。
 *
 * 🔴 界面上必须标出来（2026-08-17 Carl 拍）：配方是硬编码在扩展里的历史快照，平台改版是
 * 常态（这个项目光选择器失效就修过两轮，见 `src/shared/selector.ts`）。等哪个平台把
 * 「下载数据」改名或挪走，配方会**静默教错路** —— 用户至少得看得见这数据是哪天的。
 *
 * 🔴 只标日期，**不做自动过期降级**：我们没有任何证据能说明「多少天算过期」，硬定一个
 * 天数会误伤好数据，那是拍脑袋的投机功能。
 * 🔴 也**不挪到服务器**：先写死在扩展里，验证有用再说。
 *
 * 改这个日期 = 重新采过一批配方，`docs/platform-recipes.md` 的标题日期要一起改
 * （`test/platform-recipes-single-source.test.ts` 会盯着）。
 */
export const RECIPES_COLLECTED_AT = '2026-08-17';

/** 界面上那句话。popup 的配方提示和页面上的引导卡共用一句，别各写各的。 */
export const RECIPES_COLLECTED_NOTE = `这几步是 ${RECIPES_COLLECTED_AT} 从别人录过的脚本里整理的。`;

/** 高 = 5 个用户以上，界面上才敢说「大家都是这么导的」；中 = 2 到 4 个用户，只能说「有人这么导过」。 */
export type RecipeConfidence = 'high' | 'medium';

/** 一条走法。同一个页面上不同用户走的路不完全一样，主路线放第一条，其余是变体。 */
export interface RecipeVariant {
  /** 这条路跟主路线差在哪。主路线不写。 */
  label?: string;
  /** 步骤序列。平台按钮文字原样，非按钮的动作写成人话（例：在日历上选起止日期）。 */
  steps: string[];
}

/** 一个页面的配方。 */
export interface PlatformRecipe {
  /** 域名，全小写。 */
  host: string;
  /** 路径，末尾不带斜杠。 */
  path: string;
  /** 井号路由段，没有就是空串。带 `#` 前缀，去掉井号后面自己的 query。 */
  hash: string;
  /** 平台的中文名。 */
  platform: string;
  /** 这个页面的人话名字。 */
  page: string;
  variants: RecipeVariant[];
  /** 可选步骤：不同用户各点各的，都发生在下载动作之前。合成主路线会逼用户点一堆用不上的。 */
  optional?: { label: string; steps: string[] }[];
  /** 只在这个页面上才知道的事，一句话。 */
  tip?: string;
  /** 录过这个页面的用户数。 */
  users: number;
  /** 这些脚本成功跑完的次数。 */
  runs: number;
  /** 成功运行时长的中位数（秒）。取自 runs 的 endedAt - startedAt，不是步骤时间戳差值。 */
  medianSeconds: number;
  /** 成功运行里最长的一次（秒）。 */
  maxSeconds: number;
  confidence: RecipeConfidence;
}

/** 平台级说法的存法：同一家公司的几个后台域名，报表页收尾动作是一路的。
 *
 *  🔴 为什么是 `sites` 而不是单个 host（2026-08-17 Carl 拍）：小红书旗下五个域名都有真实
 *  用户在用，只有 `ark.xiaohongshu.com` 攒够了配方。Carl 本人开着 `creator.xiaohongshu.com`
 *  时界面上完全不认平台。一家公司一条说法，让没配方的兄弟域名也认得出来。 */
export interface PlatformGestureSource {
  /** 域名 → 这个后台是什么。界面上要说清是哪个后台，只说「小红书」太糊。 */
  sites: Record<string, GestureSite>;
  /** 一句话说清这个平台的机制。 */
  headline: string;
  steps: string[];
  /** 整条说法共用的补充说明，例：报表是异步生成的。域名自己有 note 时以域名的为准。 */
  note?: string;
}

/** 一个后台域名。 */
export interface GestureSite {
  /** 这个后台的中文名。 */
  name: string;
  /**
   * 这个后台上那个下载按钮到底叫什么。
   *
   * 🔴 按钮名必须跟着域名走（2026-08-17 第二刀）：一条说法覆盖好几个域名时，把两边的按钮名
   * 都塞进同一句里，用户站在哪一边都有一半是废话 —— 站在创作服务平台的人不需要知道千帆上
   * 那个按钮叫什么。
   *
   * 🔴 没有实证按钮名的域名（聚光 / 蒲公英 / 广告数据后台）**留空，界面上这句直接不显示**。
   * 没见过就别编。
   */
  note?: string;
}

/** 匹配命中之后交给界面的形状：platform 已经解析成当前这个域名的中文名。 */
export interface PlatformGesture {
  host: string;
  platform: string;
  headline: string;
  steps: string[];
  note: string;
}

export const RECIPES: PlatformRecipe[] = [
  {
    host: 'sycm.taobao.com',
    path: '/cc/item_rank',
    hash: '',
    platform: '生意参谋',
    page: '商品效果排行榜',
    variants: [
      { steps: ['日', '下载'] },
      { label: '先把榜单切到全部商品', steps: ['价格力商品', '全部商品', '日', '下载'] },
    ],
    users: 5,
    runs: 23,
    medianSeconds: 28,
    maxSeconds: 38,
    confidence: 'high',
  },
  {
    host: 'sycm.taobao.com',
    path: '/lyone/auto_analysis/datafetch/create',
    hash: '',
    platform: '生意参谋',
    page: '自助取数新建报表页',
    variants: [
      { steps: ['开始日期', '在日历上选日期', '输入报表名称', '生成报表', '下载报表'] },
    ],
    users: 2,
    runs: 10,
    medianSeconds: 6,
    maxSeconds: 9,
    confidence: 'medium',
  },
  {
    host: 'compass.jinritemai.com',
    path: '/shop/business-part',
    hash: '',
    platform: '抖音电商罗盘',
    page: '生意概览',
    variants: [
      { steps: ['在日历上选日期', '下载当前明细'] },
      { label: '先把统计口径切成自然日', steps: ['自然日', '在日历上选日期', '下载当前明细'] },
      { label: '直接用快捷周期', steps: ['近1天', '下载当前明细'] },
    ],
    users: 2,
    runs: 18,
    medianSeconds: 4,
    maxSeconds: 10,
    confidence: 'medium',
  },
  {
    host: 'ark.xiaohongshu.com',
    path: '/app-datacenter/overview',
    hash: '',
    platform: '小红书千帆',
    page: '数据中心概览',
    variants: [
      { steps: ['至', '在日历上选起止日期', '下载全部数据'] },
      { label: '同一个日期控件的另一个入口', steps: ['开始时间', '在日历上选起止日期', '下载全部数据'] },
    ],
    users: 2,
    runs: 3,
    medianSeconds: 12,
    maxSeconds: 37,
    confidence: 'medium',
  },
  {
    host: 'ark.xiaohongshu.com',
    path: '/app-datacenter/note-data/goods',
    hash: '',
    platform: '小红书千帆',
    page: '笔记数据商品页',
    variants: [
      { steps: ['开始时间', '在日历上选起止日期', '下载数据'] },
      { label: '直接用快捷周期', steps: ['近1日', '下载数据'] },
    ],
    tip: '这个页面生成文件慢，点完「下载数据」要等一会儿，别以为卡住了。',
    users: 3,
    runs: 10,
    medianSeconds: 38,
    maxSeconds: 125,
    confidence: 'medium',
  },
  {
    host: 'ark.xiaohongshu.com',
    path: '/app-datacenter/note-data/normal',
    hash: '',
    platform: '小红书千帆',
    page: '笔记数据普通笔记页',
    variants: [
      { steps: ['开始时间', '在日历上选起止日期', '下载数据'] },
      { label: '同一个日期控件的另一个入口', steps: ['至', '在日历上选起止日期', '下载数据'] },
    ],
    users: 2,
    runs: 6,
    medianSeconds: 26,
    maxSeconds: 99,
    confidence: 'medium',
  },
  {
    host: 'one.alimama.com',
    path: '/index.html',
    hash: '#!/report/item_promotion',
    platform: '万相台无界版',
    page: '商品推广报表',
    variants: [
      { steps: ['过去 7 天', '昨日', '下载报表', '确定', '立即前往', '下载'] },
      { label: '取文件走下载中心', steps: ['下载报表', '确定', '下载管理', '下载任务管理', '下载'] },
    ],
    optional: [
      { label: '只要某几个营销场景', steps: ['全部营销场景', '全选', '确定'] },
      { label: '换个统计维度', steps: ['维度: 商品', '全选', '确定'] },
      { label: '换累计口径', steps: ['15天累计数据', '30天累计数据'] },
      { label: '自己挑日子', steps: ['日期图标', '在日历上选起止日期', '确定'] },
    ],
    tip: '4 个人挑的筛选条件各不相同，最后那几步一模一样。',
    users: 4,
    runs: 7,
    medianSeconds: 7,
    maxSeconds: 58,
    confidence: 'medium',
  },
  {
    host: 'one.alimama.com',
    path: '/index.html',
    hash: '#!/report/account',
    platform: '万相台无界版',
    page: '账户报表',
    variants: [
      { steps: ['昨日', '下载报表', '确定', '立即前往', '下载'] },
      { label: '取文件走下载中心', steps: ['下载报表', '确定', '下载管理', '下载任务管理', '下载'] },
    ],
    optional: [
      { label: '换个统计维度', steps: ['维度: 原二级场景', '营销场景', '原二级场景', '确定'] },
      { label: '换累计口径', steps: ['15天累计数据', '30天累计数据'] },
    ],
    users: 4,
    runs: 11,
    medianSeconds: 30,
    maxSeconds: 57,
    confidence: 'medium',
  },
  {
    host: 'ad.alimama.com',
    path: '/report/overview/orders.htm',
    hash: '',
    platform: '阿里妈妈',
    page: '报表总览订单页',
    variants: [
      { steps: ['下载报表', '昨天', '确定', '下载记录', '下载'] },
    ],
    tip: '文件要等一会儿才生成好，别跟着来回点「下载报表」和「下载记录」，等它出来再点「下载」。',
    users: 2,
    runs: 3,
    medianSeconds: 46,
    maxSeconds: 51,
    confidence: 'medium',
  },
];

export const GESTURES: PlatformGestureSource[] = [
  {
    // 五个域名的实况：ark 攒了上面 3 条配方；creator 只有 1 个用户录过一条（数据分析页，
    // 按钮是「导出数据」），低置信度没进 RECIPES；ad / pgy / arkad 更薄，一条都提不出。
    // 所以「下载数据」来自 ark 的 3 条配方，「导出数据」来自 creator 那条脚本，两边都有实证，
    // 没有第三种说法。域名的中文名是我们认的，除了千帆没有独立核实过。
    sites: {
      // 按钮名来自这个域名下那 3 条配方：笔记数据两页是「下载数据」，数据概览页是「下载全部数据」。
      'ark.xiaohongshu.com': {
        name: '小红书千帆',
        note: '这个后台上那个按钮叫「下载数据」，数据概览那页叫「下载全部数据」。',
      },
      // 按钮名来自数据分析页那条脚本（1 个用户 / 11 次成功，低置信度没进 RECIPES，但按钮文字是真的）。
      'creator.xiaohongshu.com': {
        name: '小红书创作服务平台',
        note: '这个后台上那个按钮叫「导出数据」。',
      },
      // 下面 3 个域名没有一条跑成过的脚本，按钮叫什么没见过，所以不填 —— 界面上那句直接不显示。
      'ad.xiaohongshu.com': { name: '小红书聚光' },
      'pgy.xiaohongshu.com': { name: '小红书蒲公英' },
      'arkad.xiaohongshu.com': { name: '小红书广告数据后台' },
    },
    headline: '小红书这几个后台的报表页收尾都是同样几步',
    steps: ['选起止日期', '下载数据 或 导出数据'],
  },
  {
    sites: { 'one.alimama.com': { name: '万相台无界版' } },
    headline: '这个后台的报表不是当场给你',
    steps: ['下载报表', '确定', '立即前往', '下载'],
    note: '先下单，再去下载中心把文件取回来，所以等多久不固定，快的 3 秒，慢的接近 1 分钟。「立即前往」那步也可以走「下载管理」再点「下载任务管理」。',
  },
];

export type RecipeHit =
  | { kind: 'page'; recipe: PlatformRecipe }
  | { kind: 'platform'; gesture: PlatformGesture };

/** 匹配键。query 参数一律丢掉，井号路由段留着。认不出来的地址（chrome:// 之类）返回 null。 */
export function recipeKeyOf(rawUrl: string): { host: string; path: string; hash: string } | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  const host = u.hostname.toLowerCase();
  if (!host) return null;

  let path = u.pathname || '/';
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);

  // 井号路由自己也带 query（`#!/report/item_promotion?startTime=…`），切掉。
  let hash = u.hash;
  const q = hash.indexOf('?');
  if (q >= 0) hash = hash.slice(0, q);
  if (hash.length > 1 && hash.endsWith('/')) hash = hash.slice(0, -1);
  if (hash === '#') hash = '';

  return { host, path, hash };
}

/** 三层退：先找这个页面的配方，找不到退到平台通用手势，再找不到返回 null（界面上什么都不显示）。 */
export function matchRecipe(rawUrl: string | undefined | null): RecipeHit | null {
  if (!rawUrl) return null;
  const key = recipeKeyOf(rawUrl);
  if (!key) return null;

  const recipe = RECIPES.find(
    (r) => r.host === key.host && r.path === key.path && r.hash === key.hash
  );
  if (recipe) return { kind: 'page', recipe };

  // `in` 会走原型链（'constructor' 这种域名会假命中），所以用 hasOwnProperty。
  const source = GESTURES.find((g) => Object.prototype.hasOwnProperty.call(g.sites, key.host));
  if (source) {
    const site = source.sites[key.host];
    return {
      kind: 'platform',
      gesture: {
        host: key.host,
        platform: site.name,
        headline: source.headline,
        steps: source.steps,
        // 这个域名自己的说明优先。两头都没有 = 空串，界面上那句不显示。
        note: site.note ?? source.note ?? '',
      },
    };
  }

  return null;
}

/** 支撑数据怎么说。高置信度（5 个用户以上）才敢说「大家」，中置信度只能说「有人这么导过」。 */
export function supportText(recipe: PlatformRecipe): string {
  return recipe.confidence === 'high'
    ? `${recipe.users} 个人都是这么导的`
    : `有 ${recipe.users} 个人这么导过`;
}

/** 耗时怎么说。中位数说成「一半在 N 秒内跑完」，别让人以为是承诺。 */
export function timingText(recipe: PlatformRecipe): string {
  return `跑过 ${recipe.runs} 次，一半在 ${recipe.medianSeconds} 秒内跑完，最长 ${recipe.maxSeconds} 秒`;
}
