// 回归测试集 — 锁定今天积累下来的 chain 检测 + 参数检测行为。
//
// 加新规则前先 `npm test`；通过后再改。改坏哪条会立刻指出来。

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectChain } from '../src/background/api-capture';
import { detectParams, applyValuesToChains } from '../src/background/api-params';
import { computeDateMode } from '../src/shared/date-mode';
import type { Script } from '../src/shared/types';
import { extractBusinessDateRange } from '../src/shared/filename-date';
import { DEFAULT_RULES, validateRuleSet, getRules, setRemoteRules, type RuleSet } from '../src/shared/rules';
import { hasRequestBoundSignHeaders, isXhsSignedUrl } from '../src/shared/signing';
import type { CapturedRequest, ApiChain } from '../src/shared/types';

// ─────────────────────────────────────────────────────────────────────
// Fixture builder
// ─────────────────────────────────────────────────────────────────────

interface FakeReqInput {
  url: string;
  method?: string;
  startedAt?: number;
  bodyText?: string;
  responseContentType?: string;
  responseStatus?: number;
}

let idCounter = 0;
function req(input: FakeReqInput): CapturedRequest {
  return {
    requestId: 'r' + (++idCounter),
    url: input.url,
    method: input.method ?? 'GET',
    type: 'xmlhttprequest',
    startedAt: input.startedAt ?? Date.now(),
    bodyText: input.bodyText,
    responseStatus: input.responseStatus ?? 200,
    responseContentType: input.responseContentType ?? 'application/json',
  };
}

function downloadEvent(filename: string, at: number) {
  return { id: 1, filename, url: '', at };
}

// ─────────────────────────────────────────────────────────────────────
// detectChain — chain classifier
// ─────────────────────────────────────────────────────────────────────

describe('detectChain', () => {
  it('万相台 style: cross-subdomain submit → poll → OSS final classifies as high', () => {
    const t0 = 1_000_000;
    const submit = req({
      url: 'https://one.alimama.com/report/createDownLoadTask.json',
      method: 'POST',
      startedAt: t0,
      bodyText: '{"startTime":"2026-05-12","endTime":"2026-05-15"}',
    });
    const poll = req({
      url: 'https://bpcommon.alimama.com/commonapi/report/async/findPage.json?relationType=1',
      startedAt: t0 + 5000,
    });
    const finalBin = req({
      url: 'https://download.oss-cn.aliyuncs.com/report.zip',
      startedAt: t0 + 30_000,
      responseContentType: 'application/zip',
    });
    const dl = downloadEvent('report.zip', t0 + 31_000);
    const chain = detectChain(dl, [submit, poll, finalBin]);
    expect(chain).not.toBeNull();
    expect(chain!.submit?.url).toContain('createDownLoadTask');
    expect(chain!.polls.length).toBeGreaterThan(0);
    expect(chain!.confidence).toBe('high');
  });

  it('巨量千川 style: download_id query is recognized as poll, submit without keyword is fallback-matched', () => {
    const t0 = 2_000_000;
    const submit = req({
      url: 'https://qianchuan.jinritemai.com/ad/api/data/v1/common/statQuery',
      method: 'POST',
      startedAt: t0,
      bodyText: '{"start":"2026-05-12 00:00:00","end":"2026-05-15 23:59:59"}',
    });
    const poll = req({
      url: 'https://qianchuan.jinritemai.com/ad/api/data/v1/common/get_download_url?download_id=7641128181893742626',
      startedAt: t0 + 1000,
    });
    const finalBin = req({
      url: 'https://lf26-stats-sign.oceanengine.com/foo-2026-05-12-2026-05-15-x.xlsx?x-signature=abc',
      startedAt: t0 + 2000,
      responseContentType: 'application/octet-stream',
    });
    const dl = downloadEvent('foo.xlsx', t0 + 2500);
    const chain = detectChain(dl, [submit, poll, finalBin]);
    expect(chain).not.toBeNull();
    expect(chain!.polls.some(p => p.url.includes('download_id='))).toBe(true);
    expect(chain!.submit?.url).toContain('statQuery'); // matched via fallback (no submit keyword)
  });

  it('京准通 jzt style: downloadData submit + reportInfo/list POST poll + storage 合成 final → high', () => {
    const t0 = 4_000_000;
    const submit = req({
      url: 'https://jzt-api.jd.com/dataCenter/customreport/msa/report/downloadData?requestFrom=0&businessFrom=1',
      method: 'POST',
      startedAt: t0,
      bodyText: '{"startTime":"2026-06-07","endTime":"2026-06-07","startTimeStr":"2026-06-07","endTimeStr":"2026-06-07"}',
    });
    // 真实流里 downloadData 前后还有 reportInfo/check（不该被当成 submit）
    const check = req({
      url: 'https://jzt-api.jd.com/api/download/common/asyn/download/reportInfo/check?businessFrom=1',
      method: 'POST',
      startedAt: t0 + 1000,
    });
    const listPoll = req({
      url: 'https://atoms-api.jd.com/api/download/common/asyn/download/reportInfo/list',
      method: 'POST',
      startedAt: t0 + 2000,
    });
    const dl = {
      id: 1,
      filename: '京准通-报表中心-搜索词效果报表_20260607_20260607.csv',
      url: 'https://storage.jd.com/report-engine-cloud-clouds/20260608/xxx_20260607_20260607_y.csv?Expires=1&AccessKey=a&Signature=s',
      at: t0 + 3000,
    };
    const chain = detectChain(dl, [submit, check, listPoll]);
    expect(chain).not.toBeNull();
    expect(chain!.submit?.url).toContain('downloadData');
    expect(chain!.polls.some(p => p.url.includes('reportInfo/list'))).toBe(true);
    expect(chain!.confidence).toBe('high');
  });

  it('淘宝星河 adstar style: taskstart submit + filelink poll + OSS 合成 final → high（2026-07-16 5连报根因）', () => {
    // URL 全部来自真实报错 payload。生产形态：OSS final 的响应头 webRequest 抓不全 →
    // final 从 chrome.downloads URL 合成；taskstart/process.list/filelink 都在 buffer
    // 里但 2026-06-08.1 的正则全认不出 → 空壳 chain → 重放拿录制期 OSS URL（签名
    // TTL ~10s）必 403 SERVER_FORBIDDEN。
    const t0 = 6_000_000;
    const submit = req({
      url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.taskstart.json',
      method: 'POST',
      startedAt: t0,
      bodyText: '{"begin_date":"2026-07-10","end_date":"2026-07-15"}',
    });
    const processList = req({
      url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.process.list.json?t=1784185743558&_tb_token_=xxx',
      startedAt: t0 + 2000,
    });
    const filelink = req({
      url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.filelink.json?t=1784185741777&_tb_token_=xxx',
      startedAt: t0 + 4000,
    });
    // 页面双定时器轮询，process.list 可能排在最后——锁「它不进 polls」全靠 pollUrl 只认 filelink
    const processListLast = req({
      url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.process.list.json?t=1784185878445&_tb_token_=xxx',
      startedAt: t0 + 6000,
    });
    const dl = {
      id: 1,
      filename: '2026-07-10 00_00_00~2026-07-15 23_59_59-媒体(小红书)-维度(订单维度)-合作模式(种草自选)-订单明细数据看板.csv',
      url: 'https://union-file-center.oss-cn-zhangjiakou.aliyuncs.com/online_78694be4c024c2838aebe481060f7ac6?Expires=1784185872&OSSAccessKeyId=LTAI4FmnP9ZhkUeeAQpo4VPC&Signature=xHFckEKfqOx9Usgk2goVNg3HAbY%3D',
      at: t0 + 7000,
    };
    const chain = detectChain(dl, [submit, processList, filelink, processListLast]);
    expect(chain).not.toBeNull();
    expect(chain!.submit?.url).toContain('rpt.taskstart.json');
    // final 从 chrome.downloads 合成（reqs 里没有 OSS 请求）
    expect(chain!.final.url).toBe(dl.url);
    expect(chain!.confidence).toBe('high');
    // polls 只认 filelink：process.list 不带下载 URL，若它进 polls 且排最后，
    // 已发布扩展的 in-tab poll 模板兜底（最后一个 poll）会轮询一个永不给 URL 的端点。
    expect(chain!.polls.length).toBeGreaterThan(0);
    expect(chain!.polls.every(p => p.url.includes('rpt.filelink.json'))).toBe(true);
    expect(chain!.polls.some(p => p.url.includes('process.list'))).toBe(false);
  });
  it('远程规则 2026-07-16.1 fixture：过 validateRuleSet + 与 DEFAULT_RULES 零漂移（服务器发布的就是这份）', () => {
    const raw = readFileSync(join(__dirname, 'fixtures', 'rules-2026-07-16.1.json'), 'utf-8');
    const remote = JSON.parse(raw);
    expect(validateRuleSet(remote)).toBe(true);
    // 铁律二：引用不复制——fixture 若与代码里的 DEFAULT_RULES 漂移，这里立刻红
    expect(remote).toEqual(JSON.parse(JSON.stringify(DEFAULT_RULES)));
    // 用「远程规则」路径（setRemoteRules）复跑 adstar 缝链，证明热更即可生效
    setRemoteRules(remote as RuleSet);
    try {
      const t0 = 6_200_000;
      const submit = req({
        url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.taskstart.json',
        method: 'POST',
        startedAt: t0,
      });
      const filelink = req({
        url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.filelink.json?t=1&_tb_token_=x',
        startedAt: t0 + 2000,
      });
      const dl = { id: 3, filename: 'x.csv', url: 'https://union-file-center.oss-cn-zhangjiakou.aliyuncs.com/online_x?Expires=1&Signature=s', at: t0 + 3000 };
      const chain = detectChain(dl, [submit, filelink]);
      expect(chain!.submit?.url).toContain('rpt.taskstart.json');
      expect(chain!.confidence).toBe('high');
    } finally {
      setRemoteRules(null);
    }
  });
  it('淘宝星河 adstar: form-urlencoded submit body 认出 begin/end 日期参数（2026-07-16 二诊:apiParams=0→3001 判重的根源）', () => {
    // body 原文形态来自真实报错 payload 的 submit req body(startTime 段按同形态补全)
    const FORM_BODY = '_tb_token_=7ebe78b733336&bizType=1239&startTime=2026-06-12+00%3A00%3A00&endTime=2026-07-08+23%3A59%3A59&ext=%7B%22bizType%22%3A%22selfOfficial_orderInfo_detail%22%2C%22headerKeys%22%3A%22theDate%2CorderId%2CflowType%22%7D';
    const t0 = 6_300_000;
    const chain: ApiChain = {
      downloadId: 9,
      downloadFilename: 'x.csv',
      submit: req({
        url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.taskstart.json',
        method: 'POST',
        startedAt: t0,
        bodyText: FORM_BODY,
      }),
      polls: [],
      final: req({ url: 'https://union-file-center.oss-cn-zhangjiakou.aliyuncs.com/online_x?Expires=1&Signature=s', startedAt: t0 + 2000 }),
      confidence: 'high',
      reasons: [],
    };
    const params = detectParams([chain]);
    expect(params.map(p => p.name)).toEqual(['begin_date', 'end_date']);
    expect(params[0].type).toBe('date_with_time');
    expect(params[0].sample).toBe('2026-06-12 00:00:00');
    expect(params[1].sample).toBe('2026-07-08 23:59:59');

    // 注入：只换日期,编码形态逐字节保持(+ 不变 %20、%3A 原样、_tb_token_/ext 原样)
    const out = applyValuesToChains([chain], params, { begin_date: '2026-08-01', end_date: '2026-08-15' });
    expect(out[0].submit!.bodyText).toBe(
      '_tb_token_=7ebe78b733336&bizType=1239&startTime=2026-08-01+00%3A00%3A00&endTime=2026-08-15+23%3A59%3A59&ext=%7B%22bizType%22%3A%22selfOfficial_orderInfo_detail%22%2C%22headerKeys%22%3A%22theDate%2CorderId%2CflowType%22%7D'
    );

    // date-mode：修复前 0 参数 → fixed(死锁);修复后有参数 → 不再 fixed
    const mkScript = (apiParams: unknown) => ({
      id: 'x', name: 'x', targetUrl: 'https://adstar.alimama.com/portal/v2/pages/home/index.htm',
      steps: [], archive: { folderName: 'x' }, schedule: { timeOfDay: '' },
      createdAt: 0, updatedAt: 0, runs: [], apiChains: [chain], apiParams,
    }) as unknown as Script;
    expect(computeDateMode(mkScript(undefined))).toBe('fixed');
    expect(computeDateMode(mkScript(params))).not.toBe('fixed');
  });
  it('淘宝星河 adstar: 命名空间收窄——别家 alimama 端点不被误认', () => {
    // one.alimama.com（万相台）已有自己的链路；确认 adstar 专用正则不越界
    const t0 = 6_100_000;
    const other = req({
      url: 'https://one.alimama.com/report/query/taskstart.json',
      method: 'POST',
      startedAt: t0,
    });
    const dl = { id: 2, filename: 'x.csv', url: 'https://a.oss-cn.aliyuncs.com/x?Expires=1&Signature=s', at: t0 + 2000 };
    const chain = detectChain(dl, [other]);
    // 没有 union.adstar.ufc 前缀 → 不该被 adstar 专用 submit 规则捞走
    expect(chain!.reasons.join(' ')).not.toContain('union.adstar');
  });
  it('京准通 jzt: detectParams 从 downloadData 体认出 startTime/endTime 日期参数', () => {
    const t0 = 5_000_000;
    const submit = req({
      url: 'https://jzt-api.jd.com/dataCenter/customreport/msa/report/downloadData?businessFrom=1',
      method: 'POST',
      startedAt: t0,
      bodyText: JSON.stringify({
        startTime: '2026-06-01', endTime: '2026-06-07',
        startTimeStr: '2026-06-01', endTimeStr: '2026-06-07', id: 21592243,
      }),
    });
    const listPoll = req({
      url: 'https://atoms-api.jd.com/api/download/common/asyn/download/reportInfo/list',
      method: 'POST', startedAt: t0 + 2000,
    });
    const dl = {
      id: 1, filename: 'x_20260601_20260607.csv',
      url: 'https://storage.jd.com/a/x_20260601_20260607_y.csv?Signature=s', at: t0 + 3000,
    };
    const chain = detectChain(dl, [submit, listPoll])!;
    const paths = detectParams([chain]).flatMap(p => p.paths);
    expect(paths).toContain('/startTime');
    expect(paths).toContain('/endTime');
  });

  it('lenient poll matches across alimama subdomains (one. ↔ bpcommon.)', () => {
    const t0 = 3_000_000;
    const submit = req({
      url: 'https://one.alimama.com/report/createDownLoadTask.json',
      method: 'POST',
      startedAt: t0,
      bodyText: '{}',
    });
    // No task_id keyword — would only pass via lenient (same root domain, no dir constraint)
    const poll = req({
      url: 'https://bpcommon.alimama.com/api/v2/list',
      startedAt: t0 + 1000,
    });
    const finalBin = req({
      url: 'https://oss.aliyuncs.com/foo.xlsx',
      startedAt: t0 + 2000,
      responseContentType: 'application/octet-stream',
    });
    const dl = downloadEvent('foo.xlsx', t0 + 2500);
    const chain = detectChain(dl, [submit, poll, finalBin]);
    expect(chain).not.toBeNull();
    expect(chain!.polls.length).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────
// detectParams — parameter type detection
// ─────────────────────────────────────────────────────────────────────

// Build a chain where submit.bodyText is JSON and submit.url has query params —
// reflects how detectParams looks at both body strings and URL query values.
function makeChain(opts: { submitUrl: string; bodyText?: string; finalUrl?: string }): ApiChain {
  const t0 = 100_000;
  return {
    downloadId: 1,
    downloadFilename: 'x.xlsx',
    submit: req({ url: opts.submitUrl, method: 'POST', startedAt: t0, bodyText: opts.bodyText ?? '{}' }),
    polls: [],
    final: req({ url: opts.finalUrl ?? 'https://x.com/file.xlsx', startedAt: t0 + 1000 }),
    confidence: 'medium',
    reasons: [],
  };
}

describe('detectParams', () => {
  it('plain YYYY-MM-DD in body detected as date', () => {
    const ch = makeChain({
      submitUrl: 'https://x.com/submit',
      bodyText: '{"begin_date":"2026-05-12","end_date":"2026-05-15"}',
    });
    const params = detectParams([ch]);
    expect(params.length).toBe(2);
    expect(params.every(p => p.type === 'date')).toBe(true);
  });

  it('"YYYY-MM-DD HH:MM:SS" detected as date_with_time, time portion preserved in sample (巨量千川)', () => {
    const ch = makeChain({
      submitUrl: 'https://x.com/submit',
      bodyText: '{"start":"2026-05-12 00:00:00","end":"2026-05-15 23:59:59"}',
    });
    const params = detectParams([ch]);
    const begin = params.find(p => p.sample === '2026-05-12 00:00:00');
    const end = params.find(p => p.sample === '2026-05-15 23:59:59');
    expect(begin?.type).toBe('date_with_time');
    expect(end?.type).toBe('date_with_time');
  });

  it('16-digit ID in URL (巨量千川 aavid) is NOT misclassified as date_unix_ms', () => {
    // aavid=1816116436012548 (16 digits). The leading 13 digits sit in the
    // 2027-ms range, so without the lookaround fix this used to slip through.
    // begin_date=2026-05-12 is the legit date param that SHOULD be picked up.
    const ch = makeChain({
      submitUrl: 'https://x.com/submit?aavid=1816116436012548&begin_date=2026-05-12',
    });
    const params = detectParams([ch]);
    const dateParam = params.find(p => p.type === 'date');
    const tsParam = params.find(p => p.type === 'date_unix_ms');
    expect(dateParam).toBeTruthy();
    expect(tsParam).toBeFalsy(); // ← the key regression assertion
  });

  it('legitimate 13-digit ms timestamp in URL IS detected (创作者中心)', () => {
    // Standalone 13-digit run, not embedded in longer number
    const ch = makeChain({
      submitUrl: 'https://x.com/submit?begin=1778688000000&end=1778947199000',
    });
    const params = detectParams([ch]);
    expect(params.filter(p => p.type === 'date_unix_ms').length).toBeGreaterThanOrEqual(1);
  });

  it('10-digit Unix seconds detected as date_unix_s (Shopee from=/to=)', () => {
    // 1779292800 = 2026-05-21 00:00:00 UTC, 1779379199 = end of day
    const ch = makeChain({
      submitUrl: 'https://seller.shopee.tw/portal/marketing/pas/index?from=1779292800&to=1779379199',
    });
    const params = detectParams([ch]);
    expect(params.filter(p => p.type === 'date_unix_s').length).toBe(2);
    // Should NOT be misclassified as ms
    expect(params.filter(p => p.type === 'date_unix_ms').length).toBe(0);
  });

  it('YYYYMMDD detected as date_yyyymmdd', () => {
    const ch = makeChain({
      submitUrl: 'https://x.com/submit',
      bodyText: '{"begin_date":"20260512","end_date":"20260515"}',
    });
    const params = detectParams([ch]);
    expect(params.length).toBe(2);
    expect(params.every(p => p.type === 'date_yyyymmdd')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────
// validateRuleSet — gatekeeper for remote-loaded rules
// ─────────────────────────────────────────────────────────────────────

describe('validateRuleSet', () => {
  it('bundled DEFAULT_RULES is itself valid', () => {
    expect(validateRuleSet(DEFAULT_RULES)).toBe(true);
  });

  it('rejects missing version', () => {
    const bad = { ...DEFAULT_RULES, version: undefined };
    expect(validateRuleSet(bad)).toBe(false);
  });

  it('rejects malformed regex pattern (so it cannot crash detection)', () => {
    const bad: any = JSON.parse(JSON.stringify(DEFAULT_RULES));
    bad.patterns.pollUrl.push({ p: '[unterminated' });
    expect(validateRuleSet(bad)).toBe(false);
  });

  it('rejects negative chainWindowMs', () => {
    const bad = { ...DEFAULT_RULES, chainWindowMs: -1 };
    expect(validateRuleSet(bad)).toBe(false);
  });

  it('rejects non-array taskIdKeys', () => {
    const bad: any = { ...DEFAULT_RULES, taskIdKeys: 'not-an-array' };
    expect(validateRuleSet(bad)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────
// hasRequestBoundSignHeaders — xhs _webmsxyw refresh gate
// 回归：万相台/阿里妈妈也送 `x-t` header，不能误判为 xhs 触发 7.5s 重试
// ─────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────
// extractBusinessDateRange — 归档文件名按业务日期，不用 today
// ─────────────────────────────────────────────────────────────────────

describe('extractBusinessDateRange', () => {
  it('Shopee CSV: 抠出日期范围 begin/end', () => {
    expect(extractBusinessDateRange('蝦皮廣告-總體-數據-2026_05_13-2026_05_16.csv'))
      .toEqual({ begin: '2026-05-13', end: '2026-05-16' });
  });

  it('单日期: begin === end', () => {
    expect(extractBusinessDateRange('小红书_笔记_2026-05-20.xlsx'))
      .toEqual({ begin: '2026-05-20', end: '2026-05-20' });
  });

  it('YYYYMMDD 紧凑格式', () => {
    expect(extractBusinessDateRange('report_20260520.xlsx'))
      .toEqual({ begin: '2026-05-20', end: '2026-05-20' });
  });

  it('文件名里没日期 → null（调用方退到今天）', () => {
    expect(extractBusinessDateRange('report.csv')).toBeNull();
    expect(extractBusinessDateRange('export-final.xlsx')).toBeNull();
  });

  it('避开长 ID（16 位 aavid 等）被误判为 YYYYMMDD', () => {
    // aavid 1816116436012548 含 18161164 等连续 8 位，但 lookaround 限定了独立 8 位
    expect(extractBusinessDateRange('report_aavid1816116436012548.xlsx')).toBeNull();
  });

  it('非法月日（年份合规但月日不合规）→ 跳过', () => {
    expect(extractBusinessDateRange('weird_2026-13-45.csv')).toBeNull();
  });
});

describe('hasRequestBoundSignHeaders', () => {
  it('小红书 host + x-s/x-t → true (need refresh)', () => {
    const r = req({ url: 'https://ad.xiaohongshu.com/api/foo' });
    r.requestHeaders = [{ name: 'X-S', value: 'abc' }, { name: 'X-t', value: '1700000000' }];
    expect(hasRequestBoundSignHeaders(r)).toBe(true);
  });

  it('万相台 / 阿里妈妈 host + x-t → false (NOT xhs, do NOT call _webmsxyw)', () => {
    const r = req({ url: 'https://one.alimama.com/report/createDownLoadTask.json' });
    r.requestHeaders = [{ name: 'x-t', value: '1700000000' }];
    expect(hasRequestBoundSignHeaders(r)).toBe(false);
  });

  it('xiaohongshu host without x-s/x-t → false', () => {
    const r = req({ url: 'https://www.xiaohongshu.com/explore' });
    r.requestHeaders = [{ name: 'content-type', value: 'application/json' }];
    expect(hasRequestBoundSignHeaders(r)).toBe(false);
  });

  it('isXhsSignedUrl matches subdomains, rejects look-alikes', () => {
    expect(isXhsSignedUrl('https://ad.xiaohongshu.com/x')).toBe(true);
    expect(isXhsSignedUrl('https://creator.xiaohongshu.com/x')).toBe(true);
    expect(isXhsSignedUrl('https://xiaohongshu.com.evil.com/x')).toBe(false);
    expect(isXhsSignedUrl('https://alimama.com/x')).toBe(false);
  });
});

describe('remote rules overlay', () => {
  it('setRemoteRules makes a new keyword detectable; null reverts', () => {
    // Default does NOT recognize "shipout_id=" — confirm baseline first.
    const submitDefault: CapturedRequest = req({
      url: 'https://x.com/foo/bar?shipout_id=12345&aavid=1',
      method: 'GET',
      startedAt: 100,
    });
    setRemoteRules(null);
    const baselineMatch = getRules().patterns.pollUrl.some(p => p.test(submitDefault.url));
    expect(baselineMatch).toBe(false);

    // Push a custom rule set that adds `shipout_id=` to pollUrl patterns.
    const custom: RuleSet = JSON.parse(JSON.stringify(DEFAULT_RULES));
    custom.version = 'test.shipout';
    custom.patterns.pollUrl.push({ p: 'shipout[_-]?id=' });
    setRemoteRules(custom);

    const overlayMatch = getRules().patterns.pollUrl.some(p => p.test(submitDefault.url));
    expect(overlayMatch).toBe(true);
    expect(getRules().raw.version).toBe('test.shipout');

    // Revert and confirm clean state for downstream tests.
    setRemoteRules(null);
    expect(getRules().raw.version).toBe(DEFAULT_RULES.version);
  });
});
