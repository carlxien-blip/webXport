// 「模式标记 × 日期区间」联动（api-params.ts 第 3 步）。
//
// 病史：同一个病犯过三次，每次单独打补丁——
//   ① 小红书千帆 body `timeUnit: SUMMARY`（→ 单天收缩 granularity，2026-05）
//   ② 天猫 sycm `isAutoUpdate=1`（→ date-mode.ts 硬编码识别 + runner 运行时拒绝，2026-06）
//   ③ 1688 生意参谋 URL query `dateType=recent30`（本次，2026-08-06）
// 本文件锁的是把 ① 升级成通用能力后的行为：扫 body **也扫 URL query**、
// 认 `recentN` 这种带天数的相对区间标记、按**实际区间跨度**选模式，
// 且 🔴 只在「同一个 body / 同一个 URL 里既落了日期 patch、又有模式标记」时才动手。
//
// 1688 夹具 = 用户 572299496@qq.com 云端 4 条 cloud_scripts 的**原文 URL 与 apiParams**
// （chain 由 chrome.downloads 反推，submit 缺失 / polls 空 / confidence medium）。
// 天猫 adstar form body 也是真实报错 payload 原文。京东那条是按 isJztReportChain 的
// 结构**构造**的（本地没有该用户的京东脚本），只用来锁「新逻辑不碰它」。

import { describe, it, expect } from 'vitest';
import { applyValuesToChains } from '../src/background/api-params';
import type { ApiChain, ApiParam, CapturedRequest } from '../src/shared/types';

function req(url: string, extra: Partial<CapturedRequest> = {}): CapturedRequest {
  return { requestId: 'r1', url, method: 'GET', type: 'xmlhttprequest', startedAt: 0, ...extra };
}

// ── 1688：一步直下 GET，无 submit / 无 polls，日期在 final 的 query ───────────
function chain1688(finalUrl: string): ApiChain {
  return {
    downloadId: 1,
    downloadFilename: '【生意参谋】流量_流量概况_核心指标趋势2026-08-05_2026-08-05.xls',
    polls: [],
    final: req(finalUrl, { requestId: 'synthesized-from-download', type: 'other', responseStatus: 200 }),
    confidence: 'medium',
    reasons: [],
  };
}

/** 真实 apiParams（dateRange=begin|end 挤一个参数，靠字符偏移切）。 */
const P1688: ApiParam[] = [
  { name: 'begin_date', type: 'date', chainIndex: 0, paths: [], default: '30d_ago', sample: '2026-07-07',
    urlPatches: [{ target: 'final', queryParam: 'dateRange', start: 0, end: 10, type: 'date' }] },
  { name: 'end_date', type: 'date', chainIndex: 0, paths: [], default: 'yesterday', sample: '2026-08-05',
    urlPatches: [{ target: 'final', queryParam: 'dateRange', start: 11, end: 21, type: 'date' }] },
];

// 4 条真实脚本的 final URL（原文，注意 3 号那条 dateRange 在前且是 %7C 编码）
const URL_FLOW = 'https://sycm.1688.com/ms/flow/excel/ovralShopFlowSource/trend.json?spm=a360g.10049502.0.0.53bc410cz3LGkq&dateType=recent30&dateRange=2026-07-07|2026-08-05&device=0';
const URL_ITEM = 'https://sycm.1688.com/ms/item/excel/itemCoreIndexTrend.json?spm=a360g.10049585.0.0.6e08410cRHGn9S&dateType=recent30&dateRange=2026-07-07|2026-08-05&device=0';
const URL_CUSTOMER = 'https://sycm.1688.com/ms/customer/excel/coreIndexMonitorExport.json?spm=a360g.11111912.0.0.6834410cwAK07R&dateRange=2026-07-07%7C2026-08-05&dateType=recent30';
const URL_TRADE = 'https://sycm.1688.com/ms/transaction/excel/getCoreIndexTrend.json?spm=a360g.10049802.0.0.4d64410cb2nHDu&dateType=recent30&dateRange=2026-07-07%7C2026-08-05&device=0';

function run1688(url: string, begin: string, end: string): string {
  return applyValuesToChains([chain1688(url)], P1688, { begin_date: begin, end_date: end })[0].final.url;
}

describe('1688 生意参谋（真实脚本夹具）：dateType 跟着 dateRange 走', () => {
  it('录制 30 天 → AI 拉单天：dateType recent30 → day（这就是「30 天好、单日坏」那个 bug）', () => {
    expect(run1688(URL_FLOW, '2026-08-05', '2026-08-05')).toBe(
      'https://sycm.1688.com/ms/flow/excel/ovralShopFlowSource/trend.json?spm=a360g.10049502.0.0.53bc410cz3LGkq&dateType=day&dateRange=2026-08-05%7C2026-08-05&device=0'
    );
  });

  it('录制 30 天 → AI 拉 7 天：dateType → recent7（对照平台自己的页面 URL：2026-07-30|2026-08-05 配 recent7）', () => {
    expect(run1688(URL_FLOW, '2026-07-30', '2026-08-05')).toBe(
      'https://sycm.1688.com/ms/flow/excel/ovralShopFlowSource/trend.json?spm=a360g.10049502.0.0.53bc410cz3LGkq&dateType=recent7&dateRange=2026-07-30%7C2026-08-05&device=0'
    );
  });

  it('还是 30 天、只是窗口往后滚一天 → dateType 保持 recent30（值没变就不写）', () => {
    const out = run1688(URL_FLOW, '2026-07-08', '2026-08-06');
    expect(out).toContain('dateType=recent30');
    expect(out).toContain('dateRange=2026-07-08%7C2026-08-06');
  });

  it('客户概况那条（dateRange 在 dateType 之前、原文就是 %7C）单天也对', () => {
    expect(run1688(URL_CUSTOMER, '2026-08-05', '2026-08-05')).toBe(
      'https://sycm.1688.com/ms/customer/excel/coreIndexMonitorExport.json?spm=a360g.11111912.0.0.6834410cwAK07R&dateRange=2026-08-05%7C2026-08-05&dateType=day'
    );
  });

  it('4 条脚本全扫一遍：spm / device 等无关参数一个不动，只有 dateType + dateRange 变', () => {
    for (const url of [URL_FLOW, URL_ITEM, URL_CUSTOMER, URL_TRADE]) {
      const single = new URL(run1688(url, '2026-08-05', '2026-08-05'));
      const orig = new URL(url);
      expect(single.searchParams.get('dateType')).toBe('day');
      expect(single.searchParams.get('dateRange')).toBe('2026-08-05|2026-08-05');
      expect(single.searchParams.get('spm')).toBe(orig.searchParams.get('spm'));
      expect(single.searchParams.get('device')).toBe(orig.searchParams.get('device'));
      expect(single.pathname).toBe(orig.pathname);

      const seven = new URL(run1688(url, '2026-07-30', '2026-08-05'));
      expect(seven.searchParams.get('dateType')).toBe('recent7');
    }
  });
});

describe('🔴 收敛条件：不满足就一个字不改', () => {
  it('只有日期、没有模式标记 → 除日期外 URL 一字不动', () => {
    const url = 'https://sycm.1688.com/ms/flow/excel/trend.json?spm=a360g.1&dateRange=2026-07-07|2026-08-05&device=0';
    expect(run1688(url, '2026-08-05', '2026-08-05')).toBe(
      'https://sycm.1688.com/ms/flow/excel/trend.json?spm=a360g.1&dateRange=2026-08-05%7C2026-08-05&device=0'
    );
  });

  it('有模式标记、但这个 URL 上没有被 patch 的日期 → 连 URL 都不碰（原始编码原样保留）', () => {
    const withDates = chain1688(URL_FLOW);
    const noDates = chain1688('https://sycm.1688.com/ms/other/excel/x.json?dateType=recent30&device=0');
    const out = applyValuesToChains([withDates, noDates], P1688, { begin_date: '2026-08-05', end_date: '2026-08-05' });
    // chain 0 改了；chain 1 没有 date patch → 一字不变（连 URL 归一化都没发生）
    expect(out[0].final.url).toContain('dateType=day');
    expect(out[1].final.url).toBe('https://sycm.1688.com/ms/other/excel/x.json?dateType=recent30&device=0');
  });

  it('body 里有 timeUnit、但日期只 patch 在 URL 上 → body 一字不动（08-06b「洞 3」担心的误伤面）', () => {
    const bodyText = JSON.stringify({ timeUnit: 'SUMMARY', interval: 'WEEK', bizCode: 'x' });
    const chain: ApiChain = {
      downloadId: 2,
      downloadFilename: 'a.xlsx',
      submit: req('https://example.com/api/submit', { method: 'POST', bodyText }),
      polls: [],
      final: req('https://example.com/dl?date=2026-07-07'),
      confidence: 'high',
      reasons: [],
    };
    const params: ApiParam[] = [
      { name: 'begin_date', type: 'date', chainIndex: 0, paths: [], default: 'yesterday', sample: '2026-07-07',
        urlPatches: [{ target: 'submit', queryParam: 'date', start: 0, end: 10, type: 'date' }] },
      { name: 'end_date', type: 'date', chainIndex: 0, paths: [], default: 'yesterday', sample: '2026-07-07',
        urlPatches: [{ target: 'submit', queryParam: 'date', start: 0, end: 10, type: 'date' }] },
    ];
    const out = applyValuesToChains([chain], params, { begin_date: '2026-08-05', end_date: '2026-08-05' });
    expect(out[0].submit!.bodyText).toBe(bodyText);
  });

  it('只有 begin 没有 end（区间跨度算不出来）→ recentN 不改、词表也不收缩', () => {
    const onlyBegin: ApiParam[] = [P1688[0]];
    const out = applyValuesToChains([chain1688(URL_FLOW)], onlyBegin, { begin_date: '2026-08-05' });
    expect(out[0].final.url).toContain('dateType=recent30');
  });
});

describe('边界：值怎么改写', () => {
  const singleDay = { begin_date: '2026-08-05', end_date: '2026-08-05' };

  it('录的就是 day、AI 要 30 天 → 不动（从 "day" 推不出该平台多天叫什么，瞎猜比不动危险）', () => {
    const url = 'https://sycm.1688.com/ms/flow/x.json?dateType=day&dateRange=2026-08-05|2026-08-05';
    const out = run1688(url, '2026-07-07', '2026-08-05');
    expect(out).toContain('dateType=day');
    expect(out).toContain('dateRange=2026-07-07%7C2026-08-05');
  });

  it('大写 LAST30 单天 → DAY（跟着原值大小写走）', () => {
    const url = 'https://x.com/dl?dateType=LAST30&dateRange=2026-07-07|2026-08-05';
    expect(run1688(url, singleDay.begin_date, singleDay.end_date)).toContain('dateType=DAY');
  });

  it('首字母大写 Recent30 → 7 天 → Recent7（前缀原样保留）', () => {
    const url = 'https://x.com/dl?dateType=Recent30&dateRange=2026-07-07|2026-08-05';
    expect(run1688(url, '2026-07-30', '2026-08-05')).toContain('dateType=Recent7');
  });

  it('key 不像模式标记（值恰好是 recent30）→ 不误改', () => {
    const url = 'https://x.com/dl?bizScene=recent30&dateRange=2026-07-07|2026-08-05';
    expect(run1688(url, singleDay.begin_date, singleDay.end_date)).toContain('bizScene=recent30');
  });

  it('模式标记值不认识（自定义 custom）→ 不动', () => {
    const url = 'https://x.com/dl?dateType=custom&dateRange=2026-07-07|2026-08-05';
    expect(run1688(url, singleDay.begin_date, singleDay.end_date)).toContain('dateType=custom');
  });
});

// ─────────────────────────────────────────────────────────────────────
// 🔴 回归：已适配的三个平台行为一字未变
// ─────────────────────────────────────────────────────────────────────

describe('回归 · 小红书千帆（模式标记在 JSON body）', () => {
  const params: ApiParam[] = [
    { name: 'begin_date', type: 'date', chainIndex: 0, paths: ['/input/extra/startDate'], default: 'yesterday', sample: '2026-05-13' },
    { name: 'end_date', type: 'date', chainIndex: 0, paths: ['/input/extra/endDate'], default: 'yesterday', sample: '2026-05-17' },
  ];
  const mk = (timeUnit: string): ApiChain => ({
    downloadId: 1, downloadFilename: '千帆.xlsx',
    submit: req('https://qianfan.xiaohongshu.com/api/report/create', {
      method: 'POST',
      bodyText: JSON.stringify({ input: { extra: { startDate: '2026-05-13', endDate: '2026-05-17', timeUnit } } }),
    }),
    polls: [req('https://qianfan.xiaohongshu.com/api/report/status?task_id=t1')],
    final: req('https://xhs-oss.aliyuncs.com/a.xlsx?Expires=1&Signature=q'),
    confidence: 'high', reasons: [],
  });

  it('单天 → SUMMARY 仍然收缩成 DAY（老行为一字不变）', () => {
    const out = applyValuesToChains([mk('SUMMARY')], params, { begin_date: '2026-05-23', end_date: '2026-05-23' });
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.input.extra).toEqual({ startDate: '2026-05-23', endDate: '2026-05-23', timeUnit: 'DAY' });
  });

  it('多天 → SUMMARY 保持不动（不会被 recentN 那套误伤）', () => {
    const out = applyValuesToChains([mk('SUMMARY')], params, { begin_date: '2026-05-20', end_date: '2026-05-24' });
    expect(JSON.parse(out[0].submit!.bodyText!).input.extra.timeUnit).toBe('SUMMARY');
  });

  it('final 是 OSS 签名地址 → 没有日期 patch，URL 一字不动（签名不能被碰）', () => {
    const out = applyValuesToChains([mk('SUMMARY')], params, { begin_date: '2026-05-23', end_date: '2026-05-23' });
    expect(out[0].final.url).toBe('https://xhs-oss.aliyuncs.com/a.xlsx?Expires=1&Signature=q');
  });
});

describe('回归 · 天猫 sycm.taobao.com（isAutoUpdate 特判是活的保护，新逻辑不许碰它）', () => {
  const params: ApiParam[] = [
    { name: 'begin_date', type: 'date', chainIndex: 0, paths: ['/startDate'], default: 'yesterday', sample: '2026-06-06' },
    { name: 'end_date', type: 'date', chainIndex: 0, paths: ['/endDate'], default: 'yesterday', sample: '2026-06-06' },
  ];
  const chain: ApiChain = {
    downloadId: 1, downloadFilename: '生意参谋报表.xlsx',
    submit: req('https://sycm.taobao.com/lyone/fetchData/createReport.json', {
      method: 'POST',
      bodyText: JSON.stringify({
        isAutoUpdate: '1', autoUpdateCycle: 1, dateRange: 1,
        startDate: '2026-06-06', endDate: '2026-06-06', reportName: 'x',
      }),
    }),
    polls: [req('https://sycm.taobao.com/lyone/fetchData/queryDownloadUrl.json?reportId=4671087')],
    final: req('https://sycm-report.oss-cn-hangzhou.aliyuncs.com/report/4671087.xlsx?OSSAccessKeyId=LTAI5t&Expires=1781058757&Signature=abc%3D'),
    confidence: 'medium', reasons: [],
  };

  it('单天注入：isAutoUpdate / autoUpdateCycle / 数字 dateRange 全部一字不变，只有日期换', () => {
    const out = applyValuesToChains([chain], params, { begin_date: '2026-08-05', end_date: '2026-08-05' });
    expect(JSON.parse(out[0].submit!.bodyText!)).toEqual({
      isAutoUpdate: '1', autoUpdateCycle: 1, dateRange: 1,
      startDate: '2026-08-05', endDate: '2026-08-05', reportName: 'x',
    });
  });

  it('多天注入同样只换日期', () => {
    const out = applyValuesToChains([chain], params, { begin_date: '2026-08-01', end_date: '2026-08-05' });
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.isAutoUpdate).toBe('1');
    expect(body.autoUpdateCycle).toBe(1);
    expect([body.startDate, body.endDate]).toEqual(['2026-08-01', '2026-08-05']);
  });
});

describe('回归 · 淘宝星河 adstar（form-urlencoded body，逐字节）', () => {
  // 与 regression.test.ts 那条同一份真实 payload：注入后必须逐字节等价
  const FORM_BODY = '_tb_token_=7ebe78b733336&bizType=1239&startTime=2026-06-12+00%3A00%3A00&endTime=2026-07-08+23%3A59%3A59&ext=%7B%22bizType%22%3A%22selfOfficial_orderInfo_detail%22%2C%22headerKeys%22%3A%22theDate%2CorderId%2CflowType%22%7D';
  const params: ApiParam[] = [
    { name: 'begin_date', type: 'date_with_time', chainIndex: 0, paths: ['form:startTime'], default: 'yesterday', sample: '2026-06-12 00:00:00' },
    { name: 'end_date', type: 'date_with_time', chainIndex: 0, paths: ['form:endTime'], default: 'yesterday', sample: '2026-07-08 23:59:59' },
  ];
  const chain: ApiChain = {
    downloadId: 9, downloadFilename: 'x.csv',
    submit: req('https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.taskstart.json', { method: 'POST', bodyText: FORM_BODY }),
    polls: [],
    final: req('https://union-file-center.oss-cn-zhangjiakou.aliyuncs.com/online_x?Expires=1&Signature=s'),
    confidence: 'high', reasons: [],
  };

  it('单天（begin==end，最容易被新逻辑误伤的那档）也只换日期', () => {
    const out = applyValuesToChains([chain], params, { begin_date: '2026-08-05', end_date: '2026-08-05' });
    expect(out[0].submit!.bodyText).toBe(
      '_tb_token_=7ebe78b733336&bizType=1239&startTime=2026-08-05+00%3A00%3A00&endTime=2026-08-05+23%3A59%3A59&ext=%7B%22bizType%22%3A%22selfOfficial_orderInfo_detail%22%2C%22headerKeys%22%3A%22theDate%2CorderId%2CflowType%22%7D'
    );
  });
});

describe('回归 · 京东（jzt 效果报表 · 结构按 isJztReportChain 构造）', () => {
  const params: ApiParam[] = [
    { name: 'begin_date', type: 'date', chainIndex: 0, paths: ['/startDay'], default: 'yesterday', sample: '2026-08-01' },
    { name: 'end_date', type: 'date', chainIndex: 0, paths: ['/endDay'], default: 'yesterday', sample: '2026-08-05' },
  ];
  const chain: ApiChain = {
    downloadId: 3, downloadFilename: '京准通日报.xlsx',
    submit: req('https://jzt-api.jd.com/asyn/download/downloadData', {
      method: 'POST',
      bodyText: JSON.stringify({
        startDay: '2026-08-01', endDay: '2026-08-05',
        clickOrOrderCaliber: 1, reportType: 'day', giftFlag: 0,
      }),
    }),
    polls: [req('https://jzt-api.jd.com/asyn/download/reportInfo/list')],
    final: req('https://storage.jd.com/report/abc.xlsx?token=t'),
    confidence: 'high', reasons: [],
  };

  it('单天注入：reportType:"day" / clickOrOrderCaliber 等业务字段一字不动', () => {
    const out = applyValuesToChains([chain], params, { begin_date: '2026-08-05', end_date: '2026-08-05' });
    expect(JSON.parse(out[0].submit!.bodyText!)).toEqual({
      startDay: '2026-08-05', endDay: '2026-08-05',
      clickOrOrderCaliber: 1, reportType: 'day', giftFlag: 0,
    });
    expect(out[0].final.url).toBe('https://storage.jd.com/report/abc.xlsx?token=t');
  });

  it('30 天注入：reportType 仍是 "day"（不会被反向瞎改成 recent30）', () => {
    const out = applyValuesToChains([chain], params, { begin_date: '2026-07-07', end_date: '2026-08-05' });
    expect(JSON.parse(out[0].submit!.bodyText!).reportType).toBe('day');
  });
});
