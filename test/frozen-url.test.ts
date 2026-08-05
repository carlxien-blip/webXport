// 「录制当天冻死的下载地址」识别（2026-08-04 生产实证，30 天 9 条）。
//
// 根因：api-replay.ts 单步分支（!chain.submit）直接重发录制当天的 chain.final.url，
// 而那往往是 OSS / S3 一次性签名地址，带 Expires，隔天就 403。用户看到的却是
// 「过会儿重试」——重试一万次都不会好。本测试锁三件事：
//   ① 结构判定（哪些链注定用死地址、哪些单步链是好的别误伤）
//   ② 报错串判定（三条真实生产报错都认得，登录/轮询类不误伤）
//   ③ humanizeError 的**分支顺序**——新分支必须先于「Chrome 中止下载」那条命中

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  isExpiredSignedUrl,
  chainUsesFrozenSignedUrl,
  frozenUrlChains,
  looksLikeFrozenUrlFailure,
  isFrozenUrlErrorText,
  detectFrozenDownloadUrl,
} from '../src/shared/frozen-url';
import { diagnoseScript } from '../src/popup/diagnose';
import type { ApiChain, CapturedRequest, Script } from '../src/shared/types';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── 真实生产报错串（按 runner.ts:562 + downloads.ts:128/136/141 的拼接还原）──
const ERR_FORBIDDEN = 'chain 1 下载校验失败：Chrome 中止下载：SERVER_FORBIDDEN';
const ERR_HTML = 'chain 1 下载校验失败：服务器返回 .html（期望 .zip）——多半是错误页或鉴权失败';
const ERR_TINY = 'chain 1 下载校验失败：期望 .zip 但文件只有 46 字节，多半是错误响应';
// click fallback 也失败时 runner.ts:342 会再包一层
const ERR_WRAPPED = `API replay: ${ERR_FORBIDDEN}; click fallback: 超时未找到元素（30000ms）：#mx_47453`;

// ── 真实样本形态 ──────────────────────────────────────────────
function req(url: string, extra: Partial<CapturedRequest> = {}): CapturedRequest {
  return { requestId: 'r' + Math.random(), url, method: 'GET', type: 'xmlhttprequest', startedAt: 1, ...extra };
}

/** 样本一：sycm.taobao.com（0.3.50）。poll 是 queryDownloadUrl.json?reportId=<录制那次的任务号>，
 *  没识别出 submit（confidence=medium），final 是 OSS 签名地址。 */
const SYCM_CHAIN: ApiChain = {
  downloadId: 1,
  downloadFilename: '生意参谋报表.xlsx',
  polls: [req('https://sycm.taobao.com/lyone/fetchData/queryDownloadUrl.json?reportId=4671087')],
  final: req('https://sycm-report.oss-cn-hangzhou.aliyuncs.com/report/4671087.xlsx?OSSAccessKeyId=LTAI5t&Expires=1781058757&Signature=abc%3D'),
  confidence: 'medium',
  reasons: [],
};

/** 样本二：one.alimama.com 万相台。final 是 oss-accelerate 签名地址，Expires=2026-06-10 早过期。 */
const ALIMAMA_CHAIN: ApiChain = {
  downloadId: 2,
  downloadFilename: '万相台报表.zip',
  polls: [],
  final: req('https://ad-report-async-download-files.oss-accelerate.aliyuncs.com/x/y.zip?Expires=1781058757&OSSAccessKeyId=LTAI&Signature=zzz'),
  confidence: 'medium',
  reasons: [],
};

/** 不该误伤：抖店罗盘单步 GET——URL 里带 a_bogus/msToken（重放时 bdms 会重签），
 *  且录制时有个 URL 含 id= 被 pollUrl 规则误判成 poll。这类脚本现在跑得好好的。 */
const BYTEDANCE_SINGLE_STEP: ApiChain = {
  downloadId: 3,
  downloadFilename: '罗盘.xlsx',
  polls: [req('https://compass.jinritemai.com/business_api/shop/detail?shop_id=123456')],
  final: req('https://compass.jinritemai.com/business_api/shop/export?start=20260501&a_bogus=Xf1&msToken=abc'),
  confidence: 'medium',
  reasons: [],
};

/** 不该误伤：有 submit 的多步链——每次重放都会现取新地址，录制时的 final 根本用不上。 */
const HEALTHY_MULTISTEP: ApiChain = {
  downloadId: 4,
  downloadFilename: '千帆.xlsx',
  submit: req('https://qianfan.xiaohongshu.com/api/report/create', { method: 'POST' }),
  polls: [req('https://qianfan.xiaohongshu.com/api/report/status?task_id=t1')],
  final: req('https://xhs-oss.aliyuncs.com/a.xlsx?Expires=1781058757&Signature=q'),
  confidence: 'high',
  reasons: [],
};

function scriptOf(chains: ApiChain[]): Script {
  return {
    id: 's1', name: 'x', targetUrl: 'https://sycm.taobao.com/portal/home',
    steps: [], archive: { folderName: 'x' }, schedule: { timeOfDay: '' },
    createdAt: 0, updatedAt: 0, runs: [], apiChains: chains,
  };
}

describe('isExpiredSignedUrl — 绝对有效期判定', () => {
  const NOW = Date.parse('2026-08-04T00:00:00Z');

  it('OSS Expires=1781058757（2026-06-10）在 2026-08-04 已过期', () => {
    expect(isExpiredSignedUrl(ALIMAMA_CHAIN.final.url, NOW)).toBe(true);
  });

  it('Expires 还在未来 → 不判死', () => {
    const future = Math.floor(NOW / 1000) + 3600;
    expect(isExpiredSignedUrl(`https://x.aliyuncs.com/a.zip?Expires=${future}&Signature=q`, NOW)).toBe(false);
  });

  it('X-Amz-Expires=3600 是时长不是时刻，绝不能当绝对时间读（否则好地址被误判成 1970 年过期）', () => {
    expect(isExpiredSignedUrl('https://s3.amazonaws.com/a.zip?X-Amz-Date=20260804T000000Z&X-Amz-Expires=3600&X-Amz-Signature=ab', NOW)).toBe(false);
  });

  it('没有 Expires / 不是签名地址 → false（拿不准不判死）', () => {
    expect(isExpiredSignedUrl('https://one.alimama.com/export?bizId=7', NOW)).toBe(false);
    expect(isExpiredSignedUrl('', NOW)).toBe(false);
  });

  it('13 位毫秒时间戳也认', () => {
    expect(isExpiredSignedUrl('https://x.com/a.zip?Expires=1781058757000', NOW)).toBe(true);
  });

  it('乱七八糟的长数字不当时间戳（年份越界）', () => {
    expect(isExpiredSignedUrl('https://x.com/a.zip?Expires=9999999999999', NOW)).toBe(false);
  });
});

describe('chainUsesFrozenSignedUrl — 结构判定', () => {
  it('样本一 sycm（无 submit + OSS 签名 final）命中', () => {
    expect(chainUsesFrozenSignedUrl(SYCM_CHAIN)).toBe(true);
  });

  it('样本二 alimama（无 submit + oss-accelerate 签名 final）命中', () => {
    expect(chainUsesFrozenSignedUrl(ALIMAMA_CHAIN)).toBe(true);
  });

  it('抖店单步（poll 是误判、final 靠 a_bogus 重签）不命中——不能误伤在跑的脚本', () => {
    expect(chainUsesFrozenSignedUrl(BYTEDANCE_SINGLE_STEP)).toBe(false);
  });

  it('有 submit 的多步链不命中（哪怕 final 是过期签名地址——重放时会现取新的）', () => {
    expect(chainUsesFrozenSignedUrl(HEALTHY_MULTISTEP)).toBe(false);
  });

  it('frozenUrlChains 从混合脚本里只挑出坏的那条', () => {
    expect(frozenUrlChains(scriptOf([HEALTHY_MULTISTEP, SYCM_CHAIN, BYTEDANCE_SINGLE_STEP]))).toEqual([SYCM_CHAIN]);
    expect(frozenUrlChains(scriptOf([]))).toEqual([]);
    expect(frozenUrlChains({})).toEqual([]);
  });
});

describe('looksLikeFrozenUrlFailure — 三条真实生产报错都认得', () => {
  it('Chrome 中止下载：SERVER_FORBIDDEN', () => {
    expect(looksLikeFrozenUrlFailure(ERR_FORBIDDEN)).toBe(true);
  });

  it('服务器返回 .html（期望 .zip）', () => {
    expect(looksLikeFrozenUrlFailure(ERR_HTML)).toBe(true);
  });

  it('期望 .zip 但文件只有 46 字节', () => {
    expect(looksLikeFrozenUrlFailure(ERR_TINY)).toBe(true);
  });

  it('click fallback 包了一层也认得', () => {
    expect(looksLikeFrozenUrlFailure(ERR_WRAPPED)).toBe(true);
  });

  it('api-replay 预检直接判定的那条单独也认', () => {
    expect(looksLikeFrozenUrlFailure('chain 1: 录制时的下载地址已过期（有效期至 2026-06-10）——这是录制当天一次性签发的链接，需要重录一次')).toBe(true);
  });
});

describe('looksLikeFrozenUrlFailure — 不误伤', () => {
  it('登录过期类报错不命中（那条有自己的人话）', () => {
    expect(looksLikeFrozenUrlFailure('API replay: chain 1: poll exhausted (last response: {"code":5810,"msg":"You must login system first."})')).toBe(false);
  });

  it('submit 403（还没走到下载）不命中——那是登录/反爬，不是死地址', () => {
    expect(looksLikeFrozenUrlFailure('API replay: chain 1: submit HTTP 403')).toBe(false);
  });

  it('裸的 SERVER_FORBIDDEN 没有「下载校验失败」不命中（判据要窄）', () => {
    expect(looksLikeFrozenUrlFailure('SERVER_FORBIDDEN')).toBe(false);
  });

  it('下载超时 / 网络中断不命中', () => {
    expect(looksLikeFrozenUrlFailure('chain 1 下载校验失败：下载等待超时（60000ms）')).toBe(false);
  });

  it('拉到旧数据不命中（那是 stale 检测的活）', () => {
    expect(looksLikeFrozenUrlFailure('chain 1 拉到旧数据：文件日期 2026-06-04 ≠ 请求 2026-08-03')).toBe(false);
  });

  it('空串 / undefined 安全', () => {
    expect(looksLikeFrozenUrlFailure('')).toBe(false);
    expect(isFrozenUrlErrorText(undefined)).toBe(false);
  });
});

describe('detectFrozenDownloadUrl — 人话在前 + 原始报错保留在后', () => {
  it('两个信号同时命中才给人话，且带上「从点『生成报表』那一步开始录」', () => {
    const msg = detectFrozenDownloadUrl(scriptOf([SYCM_CHAIN]), ERR_FORBIDDEN);
    expect(msg).toContain('下载地址已失效');
    expect(msg).toContain('生成报表');
    // 原始串必须完整保留（诊断库回查 + 站侧分类器认签名都靠它），且人话在前
    expect(msg).toContain(ERR_FORBIDDEN);
    expect(msg!.indexOf('下载地址已失效')).toBeLessThan(msg!.indexOf(ERR_FORBIDDEN));
  });

  it('报错像，但脚本结构不是死地址（有 submit）→ null，保持原样', () => {
    expect(detectFrozenDownloadUrl(scriptOf([HEALTHY_MULTISTEP]), ERR_FORBIDDEN)).toBeNull();
  });

  it('脚本结构是死地址，但这次失败原因不是服务器拒下载 → null', () => {
    expect(detectFrozenDownloadUrl(scriptOf([SYCM_CHAIN]), 'API replay: chain 1: submit HTTP 500')).toBeNull();
  });

  it('没有 apiChains 的老脚本 → null', () => {
    expect(detectFrozenDownloadUrl({}, ERR_FORBIDDEN)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────
// 🔴 分支顺序守门：新分支必须先于「Chrome 中止下载」那条命中
//
// 真实报错串 `下载校验失败：Chrome 中止下载：SERVER_FORBIDDEN` **同时**匹配旧的
// 「Chrome 中止下载」分支——所以顺序是硬约束，不是巧合。顺序一旦被挪回去，用户又会
// 看到「过会儿重试」，整个修复静默失效。humanizeError 是 App.tsx 里的内部函数
// （引它要拽整个 React popup），所以这里按 no-cross-context-imports.test.ts 的先例
// 扫源码断言顺序，再用纯函数断言「两条都匹配」这个前提成立。
// ─────────────────────────────────────────────────────────────
describe('humanizeError 分支顺序（App.tsx）', () => {
  const APP = readFileSync(join(__dirname, '..', 'src', 'popup', 'App.tsx'), 'utf8');
  const body = APP.slice(APP.indexOf('function humanizeError'));
  // 只看**可执行代码**的顺序：注释里也会出现「Chrome 中止下载」「SERVER_FORBIDDEN」
  // 这些字样（本次修复的注释就写了），不剥注释会扫到注释、断言变成假的。
  const fnBody = body
    .slice(0, body.indexOf('\n}\n') + 3)
    .split('\n')
    .filter(line => !/^\s*\/\//.test(line))
    .join('\n');

  it('前提成立：真实报错串同时匹配旧的「Chrome 中止下载」分支 → 顺序是硬约束', () => {
    expect(/下载等待超时|下载超时|NETWORK_FAILED|Chrome 中止下载/i.test(ERR_FORBIDDEN)).toBe(true);
    expect(isFrozenUrlErrorText(ERR_FORBIDDEN)).toBe(true);
  });

  it('新分支（isFrozenUrlErrorText）出现在「Chrome 中止下载」分支之前', () => {
    const iNew = fnBody.indexOf('isFrozenUrlErrorText');
    const iDownload = fnBody.indexOf('Chrome 中止下载');
    expect(iNew).toBeGreaterThan(-1);
    expect(iDownload).toBeGreaterThan(-1);
    expect(iNew).toBeLessThan(iDownload);
  });

  it('也在 403/SERVER_FORBIDDEN 分支之前（那条给的是「重新登录」，对本 bug 同样无效）', () => {
    expect(fnBody.indexOf('isFrozenUrlErrorText')).toBeLessThan(fnBody.indexOf('SERVER_FORBIDDEN'));
  });

  it('登录判定仍然排在最前（登录优先，别把登录过期说成地址失效）', () => {
    expect(fnBody.indexOf('must login')).toBeLessThan(fnBody.indexOf('isFrozenUrlErrorText'));
  });
});

describe('diagnoseScript — 放宽后对两个真实样本都命中，且不误报', () => {
  it('样本一 sycm（reportId 型 poll，旧判据漏掉）→ error + 提示重录', () => {
    const d = diagnoseScript(scriptOf([SYCM_CHAIN]), true);
    expect(d.level).toBe('error');
    expect(d.bullets.some(b => b.includes('临时下载链接'))).toBe(true);
    expect(d.bullets.some(b => b.includes('生成报表'))).toBe(true);
  });

  it('样本二 alimama（OSS Expires 型，没有 poll，旧判据也漏掉）→ error', () => {
    const d = diagnoseScript(scriptOf([ALIMAMA_CHAIN]), true);
    expect(d.level).toBe('error');
    expect(d.bullets.some(b => b.includes('临时下载链接'))).toBe(true);
  });

  it('抖店单步 + poll 是真误判 → 不报「临时下载链接」（放宽不能误伤在跑的脚本）', () => {
    const d = diagnoseScript(scriptOf([BYTEDANCE_SINGLE_STEP]), true);
    expect(d.bullets.some(b => b.includes('临时下载链接'))).toBe(false);
  });

  it('有 submit 的健康多步链 → 不报', () => {
    const d = diagnoseScript(scriptOf([HEALTHY_MULTISTEP]), true);
    expect(d.bullets.some(b => b.includes('临时下载链接'))).toBe(false);
  });

  it('原有的 task_id 型判据没被放宽弄丢（final 不是签名地址也照报）', () => {
    const legacy: ApiChain = {
      downloadId: 9, downloadFilename: 'a.xlsx',
      polls: [req('https://x.com/api/status?task_id=abc')],
      final: req('https://x.com/api/download?fileId=9'),
      confidence: 'medium', reasons: [],
    };
    expect(diagnoseScript(scriptOf([legacy]), true).level).toBe('error');
  });
});
