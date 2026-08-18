// 首次录制时页面上那张引导卡说什么。
//
// 起因：Carl 2026-08-17 装了 0.3.57，站在小红书创作服务平台上看到这张卡，判
// 「我以为我们会对这个平台做适配」—— 卡上是一段死文案，不认平台，而且写着
// 「该切的店铺」。他在创作服务平台上是内容创作者，根本没有店铺这个东西。
//
// 这套测试锁三件事：
// 1. 三层各说各的：页面有配方 → 真实步骤；认得后台没配方 → 平台级说法；都认不出 → 通用。
// 2. 通用那层的词必须对所有人成立。店铺 / 商品 / 订单 / 卖家这类只对电商卖家成立的词
//    一个都不许有 —— 这正是这轮修的毛病，锁死防回潮。
// 3. 卡上不许出现「照着点就能导出来」这类打包票的话。9 条配方没有一条被重新执行验证过。

import { describe, it, expect } from 'vitest';
import { buildGuide, buildGuideForUrl } from '../src/shared/onboarding';
import { matchRecipe, RECIPES_COLLECTED_AT } from '../src/shared/recipes';

/** 只对电商卖家成立的词。用飞书、Google Analytics、小红书创作服务平台的人都没有这些东西。 */
const SELLER_ONLY = ['店铺', '店家', '商品', '订单', '卖家', '宝贝'];

describe('引导卡三层', () => {
  it('第一层：页面有配方 → 卡上是这个页面的真实步骤，不是通用话术', () => {
    const g = buildGuideForUrl('https://ark.xiaohongshu.com/app-datacenter/note-data/goods');
    expect(g.lead).toBe('你开着的是小红书千帆的笔记数据商品页，有 3 个人这么导过。');
    expect(g.steps).toEqual(['开始时间', '在日历上选起止日期', '下载数据']);
    expect(g.note).toContain('下载数据');
    expect(g.todo).toHaveLength(2);
  });

  it('第一层：日期写进 query 也照样认得出来（匹配键不比整条网址）', () => {
    const plain = buildGuideForUrl('https://sycm.taobao.com/cc/item_rank');
    const withQuery = buildGuideForUrl('https://sycm.taobao.com/cc/item_rank?dateRange=2026-08-01');
    expect(withQuery).toEqual(plain);
    expect(plain.steps).toEqual(['日', '下载']);
  });

  it('第二层：Carl 那个页面 —— 创作服务平台没配方，但认得出是哪个后台', () => {
    const g = buildGuideForUrl('https://creator.xiaohongshu.com/statistics/data-analysis');
    expect(g.lead).toBe('你开着的是小红书创作服务平台，小红书这几个后台的报表页收尾都是同样几步。');
    expect(g.steps).toEqual(['选起止日期', '下载数据 或 导出数据']);
    // 只说他这一边的按钮名。千帆上那个按钮叫什么，对站在创作服务平台的人是废话。
    expect(g.note).toBe('这个后台上那个按钮叫「导出数据」。');
  });

  it('第二层：站在千帆的未知页面上，只说千帆自己的按钮名', () => {
    const g = buildGuideForUrl('https://ark.xiaohongshu.com/app-datacenter/whatever');
    expect(g.note).toBe('这个后台上那个按钮叫「下载数据」，数据概览那页叫「下载全部数据」。');
    expect(g.note).not.toContain('导出数据');
  });

  it('第二层：没实证按钮名的域名，卡上那句补充说明整行不出现', () => {
    const g = buildGuideForUrl('https://pgy.xiaohongshu.com/solar/pre-trade/home');
    expect(g.lead).toContain('小红书蒲公英');
    expect(g.steps).toEqual(['选起止日期', '下载数据 或 导出数据']);
    expect(g.note).toBe('');
  });

  it('第三层：认不出来就给通用文案，一步都不编', () => {
    const g = buildGuideForUrl('https://mms.pinduoduo.com/home');
    expect(g.steps).toEqual([]);
    expect(g.note).toBe('');
    expect(g.todo).toHaveLength(3);
    expect(g).toEqual(buildGuide(null));
  });

  it('拿不到地址也不炸，退到通用文案', () => {
    expect(buildGuideForUrl(undefined)).toEqual(buildGuide(null));
    expect(buildGuideForUrl('about:blank')).toEqual(buildGuide(null));
  });
});

describe('配方会过期，卡上得让人看得见这是哪天的数据', () => {
  it('摆了步骤就必须标采集日期', () => {
    for (const url of [
      'https://ark.xiaohongshu.com/app-datacenter/note-data/goods',
      'https://creator.xiaohongshu.com/statistics/data-analysis',
      'https://one.alimama.com/index.html#!/report/account',
    ]) {
      const g = buildGuideForUrl(url);
      expect(g.steps.length, url).toBeGreaterThan(0);
      expect(g.source, url).toContain(RECIPES_COLLECTED_AT);
    }
  });

  it('通用那层没摆任何步骤，就没有日期可标', () => {
    expect(buildGuide(null).source).toBe('');
  });

  it('不写成免责声明腔 —— 只说这是哪天的数据，不吓唬人', () => {
    const g = buildGuideForUrl('https://creator.xiaohongshu.com/whatever');
    expect(g.source).not.toMatch(/风险|自行承担|不保证|概不负责|请注意/);
  });
});

describe('通用那层的词必须对所有人成立', () => {
  it('🔴 一个只对电商卖家成立的词都不许有', () => {
    const generic = buildGuide(null);
    const text = [generic.lead, generic.note, ...generic.steps, ...generic.todo].join('\n');
    for (const word of SELLER_ONLY) {
      expect(text, `通用文案里出现了「${word}」`).not.toContain(word);
    }
  });

  it('通用文案还是得说清让他干什么 —— 不能为了去词把话删空', () => {
    const generic = buildGuide(null);
    expect(generic.lead.length).toBeGreaterThan(20);
    expect(generic.todo.join('')).toContain('日期');
    expect(generic.todo.join('')).toContain('完成');
  });
});

describe('卡上的话不打包票', () => {
  it('不许说照着点就能导出来 —— 9 条配方一条都没被重新执行验证过', () => {
    const urls = [
      'https://ark.xiaohongshu.com/app-datacenter/note-data/goods',
      'https://creator.xiaohongshu.com/statistics/data-analysis',
      'https://one.alimama.com/index.html#!/report/account',
      'https://mms.pinduoduo.com/home',
    ];
    for (const url of urls) {
      const g = buildGuideForUrl(url);
      const text = [g.lead, g.note, ...g.steps, ...g.todo].join('\n');
      expect(text, url).not.toMatch(/保证|一定能|照着点就/);
    }
  });

  it('认得平台时明说那是别人走过的路', () => {
    const g = buildGuideForUrl('https://ark.xiaohongshu.com/app-datacenter/overview');
    expect(g.todo[0]).toContain('别人走过的路');
  });
});

describe('死规矩：中文标点全角、没有 emoji', () => {
  it('三层的文案都过', () => {
    const samples = [
      buildGuide(null),
      buildGuideForUrl('https://creator.xiaohongshu.com/statistics/data-analysis'),
      ...['https://ark.xiaohongshu.com/app-datacenter/note-data/goods',
          'https://sycm.taobao.com/cc/item_rank',
          'https://one.alimama.com/index.html#!/report/item_promotion',
          'https://ad.alimama.com/report/overview/orders.htm'].map(buildGuideForUrl),
    ];
    for (const g of samples) {
      const text = [g.lead, g.note, ...g.steps, ...g.todo].join('\n');
      // 半角逗号/句号/冒号/分号/叹号/问号（数字里的小数点不算，配方里没有小数）
      expect(text, `半角标点：${text}`).not.toMatch(/[,;:!?]/);
      expect(text, `emoji：${text}`).not.toMatch(/\p{Extended_Pictographic}/u);
      // 破折号（canon 明确不要）
      expect(text, `破折号：${text}`).not.toContain('——');
    }
  });
});

describe('每条配方都能长出一张说得通的卡', () => {
  it('9 条配方全跑一遍：开头认平台、步骤至少两步', () => {
    const urls = [
      'https://sycm.taobao.com/cc/item_rank',
      'https://sycm.taobao.com/lyone/auto_analysis/datafetch/create',
      'https://compass.jinritemai.com/shop/business-part',
      'https://ark.xiaohongshu.com/app-datacenter/overview',
      'https://ark.xiaohongshu.com/app-datacenter/note-data/goods',
      'https://ark.xiaohongshu.com/app-datacenter/note-data/normal',
      'https://one.alimama.com/index.html#!/report/item_promotion',
      'https://one.alimama.com/index.html#!/report/account',
      'https://ad.alimama.com/report/overview/orders.htm',
    ];
    for (const url of urls) {
      expect(matchRecipe(url)?.kind, url).toBe('page');
      const g = buildGuideForUrl(url);
      expect(g.lead.startsWith('你开着的是'), url).toBe(true);
      expect(g.steps.length, url).toBeGreaterThanOrEqual(2);
      expect(g.todo, url).toHaveLength(2);
    }
  });
});
