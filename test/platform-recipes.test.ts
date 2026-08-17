// 平台配方的匹配逻辑 + 数据完整性。
//
// 这套测试锁三件容易破的事：
// 1. 匹配键必须是「域名 + 路径 + 井号路由段」。上一班实测：只比整条网址有 17% 误报
//    （生意参谋点「日」把 dateRange 写进 query，同一个页面看着像换页了）；只比路径
//    又会把万相台好几个报表页并成一个 `/index.html`。
// 2. 匹配不上必须返回 null，界面上什么都不显示。不许退化成「暂无数据」这类空状态。
// 3. 支撑数据的口径：5 个用户以上才说「大家都是这么导的」，2 到 4 个用户只能说
//    「有人这么导过」。Carl 2026-08-17 明确要求的区分。

import { describe, it, expect } from 'vitest';
import {
  RECIPES,
  GESTURES,
  recipeKeyOf,
  matchRecipe,
  supportText,
  timingText,
} from '../src/shared/recipes';

describe('recipeKeyOf', () => {
  it('丢掉 query 参数 —— 生意参谋点「日」会把 dateRange 写进网址，那不是换页', () => {
    const a = recipeKeyOf('https://sycm.taobao.com/cc/item_rank?dateRange=2026-08-01%7C2026-08-01&dateType=day');
    const b = recipeKeyOf('https://sycm.taobao.com/cc/item_rank');
    expect(a).toEqual(b);
    expect(a).toEqual({ host: 'sycm.taobao.com', path: '/cc/item_rank', hash: '' });
  });

  it('留着井号路由段 —— 万相台两个报表页路径一样，只有井号不同', () => {
    const item = recipeKeyOf('https://one.alimama.com/index.html#!/report/item_promotion');
    const account = recipeKeyOf('https://one.alimama.com/index.html#!/report/account');
    expect(item!.path).toBe(account!.path);
    expect(item!.hash).not.toBe(account!.hash);
  });

  it('井号路由自己带的 query 也切掉', () => {
    expect(recipeKeyOf('https://one.alimama.com/index.html#!/report/account?startTime=2026-08-16')!.hash)
      .toBe('#!/report/account');
  });

  it('域名统一小写，末尾斜杠去掉', () => {
    expect(recipeKeyOf('https://SYCM.Taobao.com/cc/item_rank/')).toEqual({
      host: 'sycm.taobao.com', path: '/cc/item_rank', hash: '',
    });
  });

  it('认不出来的地址返回 null', () => {
    expect(recipeKeyOf('chrome://extensions')).toBeNull();
    expect(recipeKeyOf('about:blank')).toBeNull();
    expect(recipeKeyOf('')).toBeNull();
    expect(recipeKeyOf('不是网址')).toBeNull();
  });
});

describe('matchRecipe 三层退', () => {
  it('第一层：页面对上了就给这个页面的配方', () => {
    const hit = matchRecipe('https://sycm.taobao.com/cc/item_rank?dateType=day');
    expect(hit?.kind).toBe('page');
    if (hit?.kind !== 'page') throw new Error('unreachable');
    expect(hit.recipe.page).toBe('商品效果排行榜');
    expect(hit.recipe.variants[0].steps).toEqual(['日', '下载']);
  });

  it('第一层：井号不同 = 不同页面，不许串', () => {
    const item = matchRecipe('https://one.alimama.com/index.html#!/report/item_promotion');
    const account = matchRecipe('https://one.alimama.com/index.html#!/report/account');
    expect(item?.kind).toBe('page');
    expect(account?.kind).toBe('page');
    if (item?.kind !== 'page' || account?.kind !== 'page') throw new Error('unreachable');
    expect(item.recipe.page).toBe('商品推广报表');
    expect(account.recipe.page).toBe('账户报表');
  });

  it('第二层：同域名但页面对不上 → 退到平台通用手势', () => {
    const hit = matchRecipe('https://ark.xiaohongshu.com/app-datacenter/some-other-page');
    expect(hit?.kind).toBe('platform');
    if (hit?.kind !== 'platform') throw new Error('unreachable');
    expect(hit.gesture.platform).toBe('小红书千帆');
    expect(hit.gesture.steps).toEqual(['选起止日期', '下载数据 或 导出数据']);
  });

  it('第二层：小红书那 5 个域名都认得，各自报自己的后台名', () => {
    // Carl 2026-08-17 站在 creator 上看到卡片完全不认平台，才有这一轮。
    const expected: Record<string, string> = {
      'ark.xiaohongshu.com': '小红书千帆',
      'creator.xiaohongshu.com': '小红书创作服务平台',
      'ad.xiaohongshu.com': '小红书聚光',
      'pgy.xiaohongshu.com': '小红书蒲公英',
      'arkad.xiaohongshu.com': '小红书广告数据后台',
    };
    for (const [host, name] of Object.entries(expected)) {
      const hit = matchRecipe(`https://${host}/whatever/page`);
      expect(hit?.kind, host).toBe('platform');
      if (hit?.kind !== 'platform') continue;
      expect(hit.gesture.host, host).toBe(host);
      expect(hit.gesture.platform, host).toBe(name);
      // 一家公司一条主句：五个域名的步骤必须逐字相同。
      expect(hit.gesture.steps, host).toEqual(['选起止日期', '下载数据 或 导出数据']);
    }
  });

  it('🔴 按钮名跟着域名走 —— 只说他这一边的，别的后台叫什么对他是废话', () => {
    const ark = matchRecipe('https://ark.xiaohongshu.com/app-datacenter/whatever');
    const creator = matchRecipe('https://creator.xiaohongshu.com/whatever');
    if (ark?.kind !== 'platform' || creator?.kind !== 'platform') throw new Error('unreachable');

    expect(ark.gesture.note).toContain('下载数据');
    expect(ark.gesture.note).not.toContain('导出数据');

    expect(creator.gesture.note).toContain('导出数据');
    expect(creator.gesture.note).not.toContain('下载全部数据');
    expect(creator.gesture.note).not.toContain('千帆');
  });

  it('🔴 没实证按钮名的 3 个域名不编 —— 补充句留空，界面上不显示', () => {
    for (const host of ['ad.xiaohongshu.com', 'pgy.xiaohongshu.com', 'arkad.xiaohongshu.com']) {
      const hit = matchRecipe(`https://${host}/whatever`);
      if (hit?.kind !== 'platform') throw new Error('unreachable');
      expect(hit.gesture.note, host).toBe('');
    }
  });

  it('域名自己没说明就退到整条说法共用的那句（万相台的异步机制）', () => {
    const hit = matchRecipe('https://one.alimama.com/index.html');
    if (hit?.kind !== 'platform') throw new Error('unreachable');
    expect(hit.gesture.note).toContain('下载中心');
  });

  it('第二层：creator 上有配方的页面也没有 —— 那条低置信度脚本没进 RECIPES', () => {
    // 数据分析页只有 1 个用户录过，Carl 的口径是低置信度不展示，所以它只能退到平台层。
    const hit = matchRecipe('https://creator.xiaohongshu.com/statistics/data-analysis');
    expect(hit?.kind).toBe('platform');
  });

  it('第二层：万相台不带井号（还没进任何报表页）→ 退到平台手势，不许当成某个报表页', () => {
    const hit = matchRecipe('https://one.alimama.com/index.html');
    expect(hit?.kind).toBe('platform');
    if (hit?.kind !== 'platform') throw new Error('unreachable');
    expect(hit.gesture.platform).toBe('万相台无界版');
  });

  it('第三层：生意参谋没有平台级手势，首页对不上就什么都不给', () => {
    // 生意参谋首页跨用户相似度 0.16 —— 三个人从这里点进三件完全不同的事，
    // 硬合成一条配方就是教错路。
    expect(matchRecipe('https://sycm.taobao.com/portal/home.htm')).toBeNull();
  });

  it('第三层：完全没见过的站什么都不给', () => {
    expect(matchRecipe('https://mms.pinduoduo.com/home')).toBeNull();
    expect(matchRecipe('https://www.google.com/')).toBeNull();
  });

  it('拿不到当前标签页地址时不炸', () => {
    expect(matchRecipe(undefined)).toBeNull();
    expect(matchRecipe(null)).toBeNull();
    expect(matchRecipe('chrome://newtab')).toBeNull();
  });
});

describe('配方数据本身', () => {
  it('只收高和中置信度的 9 条（低置信度那 8 条 Carl 2026-08-17 拍了不展示）', () => {
    expect(RECIPES).toHaveLength(9);
    expect(RECIPES.every((r) => r.confidence === 'high' || r.confidence === 'medium')).toBe(true);
  });

  it('匹配键不重复', () => {
    const keys = RECIPES.map((r) => `${r.host}|${r.path}|${r.hash}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('每条配方自己的 host/path/hash 拿去匹配，匹配回它自己', () => {
    for (const r of RECIPES) {
      const hit = matchRecipe(`https://${r.host}${r.path}${r.hash}`);
      expect(hit?.kind, `${r.platform} ${r.page}`).toBe('page');
      if (hit?.kind !== 'page') continue;
      expect(hit.recipe.page).toBe(r.page);
    }
  });

  it('每条至少有一条走法，每条走法至少两步', () => {
    for (const r of RECIPES) {
      expect(r.variants.length, `${r.page}`).toBeGreaterThan(0);
      for (const v of r.variants) expect(v.steps.length, `${r.page}`).toBeGreaterThanOrEqual(2);
    }
  });

  it('耗时和支撑数据都是正数，中位数不超过最长那次', () => {
    for (const r of RECIPES) {
      expect(r.users, `${r.page}`).toBeGreaterThanOrEqual(2);
      expect(r.runs, `${r.page}`).toBeGreaterThan(0);
      expect(r.medianSeconds, `${r.page}`).toBeGreaterThan(0);
      expect(r.maxSeconds, `${r.page}`).toBeGreaterThanOrEqual(r.medianSeconds);
    }
  });

  it('平台手势必须有配方撑着，不许凭空长一个手势出来', () => {
    // 2026-08-17 放宽的口径：一条说法可以覆盖同一家的几个域名（小红书 5 个），
    // 但这一家里**至少有一个域名**得有真配方，不然就是编的。
    for (const g of GESTURES) {
      const hosts = Object.keys(g.sites);
      const backed = hosts.some((h) => RECIPES.some((r) => r.host === h));
      expect(backed, hosts.join(' / ')).toBe(true);
    }
  });

  it('一个域名只能归一条平台说法，不许两条抢', () => {
    const hosts = GESTURES.flatMap((g) => Object.keys(g.sites));
    expect(new Set(hosts).size).toBe(hosts.length);
  });
});

describe('支撑数据的措辞口径', () => {
  it('高置信度（5 个用户）才说「大家都是这么导的」这个力度', () => {
    const high = RECIPES.filter((r) => r.confidence === 'high');
    expect(high.length).toBeGreaterThan(0);
    for (const r of high) {
      expect(r.users, `${r.page}`).toBeGreaterThanOrEqual(5);
      expect(supportText(r)).toBe(`${r.users} 个人都是这么导的`);
    }
  });

  it('中置信度只有 2 到 4 个用户，只能说「有人这么导过」', () => {
    const mid = RECIPES.filter((r) => r.confidence === 'medium');
    for (const r of mid) {
      expect(r.users, `${r.page}`).toBeGreaterThanOrEqual(2);
      expect(r.users, `${r.page}`).toBeLessThan(5);
      expect(supportText(r)).toBe(`有 ${r.users} 个人这么导过`);
      expect(supportText(r)).not.toContain('大家');
    }
  });

  it('耗时说成「一半在 N 秒内跑完」，不说成承诺', () => {
    const r = RECIPES[0];
    expect(timingText(r)).toBe(`跑过 ${r.runs} 次，一半在 ${r.medianSeconds} 秒内跑完，最长 ${r.maxSeconds} 秒`);
    for (const x of RECIPES) {
      expect(timingText(x)).not.toMatch(/保证|一定|只要/);
    }
  });
});
