// click 重放这条路上的两个洞（2026-08-06 真实用户验证暴露，0.3.52 之后）。
//
// 洞 A：click 失败**根本不上报**——`runScriptInner` 的 API 分支是
//      `if (成功) {...} else { reportFailedRun }`，click 分支只有 `if (成功)`，没有 else。
//      服务器上什么都不留（1688 用户 08-06 17:33 那次 click 失败，生产库零记录，
//      整个现场丢了）。同时失败卡片上那句「✓ 诊断已自动发回作者」只看上报开关、
//      不看有没有真发出去，用户看到的是假的。
// 洞 B：`waitForDownloadValidation` 三个调用点全在 API / 京东 / 京准通那几条路上，
//      click 一个都不调——它判成功的唯一依据是「过程中抓到了至少一个文件」，
//      空文件照样算成功。而未适配平台的用户全走 click。
//
// 🔴 洞 B 的修法是**克制**的：click 路径**只判 0 字节**，扩展名一项完全不做
//    （那条路没有 chain、拿不到期望格式，做了就是靠猜）。本文件的重点因此是
//    「不该拦的没拦」——click 现在跑得好好的，误杀一条正常导出比漏判一次空文件糟得多。

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { diagnosticNotice } from '../src/shared/script-health';
import type { RunResult, Script } from '../src/shared/types';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── chrome 桩：downloads.ts / platform-report.ts 在**模块加载时**就读
//    chrome.runtime.getManifest()，所以必须先于 import 存在。
const storage: Record<string, unknown> = {};
const fetchMock = vi.fn(async () => ({ ok: true }) as unknown as Response);
vi.stubGlobal('chrome', {
  runtime: { getManifest: () => ({ version: '0.3.52-test' }) },
  storage: {
    local: {
      get: async (k: string) => (k in storage ? { [k]: storage[k] } : {}),
      set: async (o: Record<string, unknown>) => { Object.assign(storage, o); },
    },
    onChanged: { addListener: () => { /* noop */ } },
  },
});
vi.stubGlobal('fetch', fetchMock);

const { emptyDownloadFailure, checkItem } = await import('../src/background/downloads');
const { reportFailedRun, setReportFailures } = await import('../src/background/platform-report');
type Validation = ReturnType<typeof checkItem>;

/** 一条下载完成记录。 */
function dl(filename: string, fileSize: number): chrome.downloads.DownloadItem {
  return {
    id: 1, state: 'complete', filename, fileSize,
    bytesReceived: Math.max(fileSize, 0), error: undefined,
  } as unknown as chrome.downloads.DownloadItem;
}
/** click 路径实际怎么调：expectedExt 传空串（那条路拿不到期望格式）。 */
function clickCheck(filename: string, fileSize: number): Validation {
  return checkItem(dl(filename, fileSize), '');
}

// ─────────────────────────────────────────────────────────────
// 洞 B：click 路径的 0 字节判定
// ─────────────────────────────────────────────────────────────
describe('checkItem：click 路径拿不到期望格式时，0 字节仍打 empty 标', () => {
  it('0 字节（期望格式未知）→ empty:true，click 分支就认这一个标', () => {
    const v = clickCheck('/d/webxport/a/x_2026-08-06.xlsx', 0);
    expect(v.ok).toBe(false);
    expect(v.empty).toBe(true);
  });

  it.each(['.xlsx', '.xls', '.csv', '.zip', '.txt'])('0 字节 %s 都打标（平台给什么格式都一样）', (ext) => {
    expect(clickCheck(`/d/webxport/a/x${ext}`, 0).empty).toBe(true);
  });

  it('🔴 有内容的文件绝不打 empty 标 —— 哪怕它因为别的原因被判失败', () => {
    // 这条是 click 不误杀的基石：click 只看 empty，别的判定一律不作数。
    expect(clickCheck('/d/webxport/a/x.txt', 320).empty).toBeUndefined();   // 读表脚本的渲染文本
    expect(clickCheck('/d/webxport/a/x.html', 900).empty).toBeUndefined();  // 错误页
    expect(clickCheck('/d/webxport/a/x.xlsx', 50_000).empty).toBeUndefined();
  });
});

describe('emptyDownloadFailure：一次 run 的 n 个文件 → 判不判失败', () => {
  const empty: Validation = { ok: false, empty: true, reason: '下载下来的文件是空的（0 字节），平台这次没给出数据。先自己在这个平台后台手动导出同一天试试' };
  const good: Validation = { ok: true };
  const timedOut: Validation = { ok: false, reason: '下载等待超时（15000ms）' };
  const wrongExt: Validation = { ok: false, reason: '下载下来的是 .txt 文件，不是期望的 .xls（320 字节）' };

  it('🔴 唯一一个文件是空的 → 判失败，且报错就是那句人话', () => {
    const r = emptyDownloadFailure([empty]);
    expect(r).toContain('空的');
    expect(r).toContain('手动导出');
  });

  it('两个文件都空 → 判失败', () => {
    expect(emptyDownloadFailure([empty, empty])).not.toBeNull();
  });

  // ── 下面全是「不该拦的没拦」 ──────────────────────────────
  it('🔴 正常导出（一个有内容的文件）→ 放行', () => {
    expect(emptyDownloadFailure([good])).toBeNull();
  });

  it('🔴 多文件全有内容 → 放行', () => {
    expect(emptyDownloadFailure([good, good, good])).toBeNull();
  });

  it('🔴 一空一有内容 → 放行（拿到数据了就算成功，宁可漏判不可误判）', () => {
    expect(emptyDownloadFailure([empty, good])).toBeNull();
    expect(emptyDownloadFailure([good, empty])).toBeNull();
  });

  it('🔴 查不到 / 等超时（没 empty 标）→ 放行，绝不因为「没查清楚」判死', () => {
    expect(emptyDownloadFailure([timedOut])).toBeNull();
    expect(emptyDownloadFailure([timedOut, timedOut])).toBeNull();
  });

  it('🔴 扩展名不符这类判定在 click 路径不作数 → 放行', () => {
    expect(emptyDownloadFailure([wrongExt])).toBeNull();
  });

  it('🔴 一个文件都没查（ids 全拿不到 / 空数组）→ 放行', () => {
    expect(emptyDownloadFailure([])).toBeNull();
    expect(emptyDownloadFailure([], 3)).toBeNull();
  });

  // 🔴 分母不变量：调用处只查「拿得到 download id 的那些」，分母却必须是**全部文件**。
  // 少查一个就证不了「全都空」——否则规则悄悄退化成「拿得到 id 的都空就判失败」，
  // 于是「一个有内容但 id 未知 + 一个 0 字节」被判失败，正好是最想避免的那种误杀。
  it('🔴 两个文件只查到一个（另一个 id 缺失）且查到的那个是空 → 整项跳过，不判失败', () => {
    expect(emptyDownloadFailure([empty], 2)).toBeNull();
  });

  it('🔴 三个文件只查到两个、两个都空 → 仍然整项跳过', () => {
    expect(emptyDownloadFailure([empty, empty], 3)).toBeNull();
  });

  it('分母对得上（全部文件都查了）才判失败', () => {
    expect(emptyDownloadFailure([empty], 1)).not.toBeNull();
    expect(emptyDownloadFailure([empty, empty], 2)).not.toBeNull();
  });

  it('不传分母 = 按查到的算（老调用方式不受影响）', () => {
    expect(emptyDownloadFailure([empty])).not.toBeNull();
  });

  it('真实形态串一遍：读表脚本的 .txt（有内容）+ 平台 xlsx → 放行', () => {
    expect(emptyDownloadFailure([clickCheck('/d/a/表_20260806.txt', 4_200), clickCheck('/d/a/报表.xlsx', 50_000)])).toBeNull();
  });

  it('真实形态串一遍：平台什么都没给（唯一产物是 0 字节 .txt）→ 判失败', () => {
    expect(emptyDownloadFailure([clickCheck('/d/a/1688流量_2026-08-05.txt', 0)])).not.toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────
// 洞 A：失败上报 + 界面那句话
// ─────────────────────────────────────────────────────────────
describe('reportFailedRun 返回「这次真发出去了吗」', () => {
  const script = { id: 's1', targetUrl: 'https://sycm.1688.com/x', apiChains: [] } as unknown as Script;
  const failed = (error: string): RunResult => ({ startedAt: 1, endedAt: 2, status: 'failed', error, downloadedFiles: [] });

  it('默认开关开着、第一次报 → true，且真发了一次请求', () => {
    fetchMock.mockClear();
    return reportFailedRun(script, failed('click 失败：超时未找到元素 #btn')).then(sent => {
      expect(sent).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  it('1 小时内同样的失败再报 → false，且没再发请求（去重闸）', async () => {
    fetchMock.mockClear();
    const sent = await reportFailedRun(script, failed('click 失败：超时未找到元素 #btn'));
    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('没有错误串 → false', async () => {
    expect(await reportFailedRun(script, { startedAt: 1, endedAt: 2, status: 'failed', downloadedFiles: [] })).toBe(false);
  });

  it('上报开关关掉 → false', async () => {
    await setReportFailures(false);
    fetchMock.mockClear();
    expect(await reportFailedRun(script, failed('另一个全新的错误'))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    await setReportFailures(true);
  });
});

describe('diagnosticNotice：界面那句话不许再说假的', () => {
  const run = (over: Partial<RunResult> = {}): RunResult =>
    ({ startedAt: 1, endedAt: 2, status: 'failed', error: 'x', downloadedFiles: [], ...over });

  it('🔴 明确没发出去（reported=false）→ 绝不说「已发回作者」', () => {
    const s = diagnosticNotice(run({ reported: false }), true);
    expect(s).not.toContain('已自动发回作者');
    expect(s).toContain('没发出去');
  });

  it('真发出去了（reported=true）→ 才说「已发回作者」', () => {
    expect(diagnosticNotice(run({ reported: true }), true)).toContain('已自动发回作者');
  });

  it('上报开关关着 → 说关闭中（优先级最高，盖过 reported）', () => {
    expect(diagnosticNotice(run({ reported: true }), false)).toContain('关闭中');
    expect(diagnosticNotice(run({ reported: false }), false)).toContain('关闭中');
  });

  it('老运行记录（reported=undefined）→ 维持原文案，别把在正常上报的说成没发', () => {
    expect(diagnosticNotice(run(), true)).toContain('已自动发回作者');
  });

  it('🔴 串起来：一次被去重挡掉的失败（API 那条闸也一样）→ 界面不再说「已发回作者」', async () => {
    const script = { id: 's-dedupe', targetUrl: 'https://one.alimama.com/x', apiChains: [] } as unknown as Script;
    const failed: RunResult = { startedAt: 1, endedAt: 2, status: 'failed', error: 'API replay: chain 1 submit HTTP 403', downloadedFiles: [] };
    const first = await reportFailedRun(script, failed);   // 真发出去
    const second = await reportFailedRun(script, failed);  // 1 小时内同样的失败 → 被闸挡掉
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(diagnosticNotice({ ...failed, reported: first }, true)).toContain('已自动发回作者');
    expect(diagnosticNotice({ ...failed, reported: second }, true)).not.toContain('已自动发回作者');
  });
});

// ─────────────────────────────────────────────────────────────
// 结构守门：click 分支必须真的挂上这两样
// （runner.ts 是 background 模块，跑起来要整套 chrome + tab，照
//  frozen-url.test.ts / no-cross-context-imports.test.ts 的先例扫源码。）
// ─────────────────────────────────────────────────────────────
describe('runner.ts click 分支结构', () => {
  const SRC = readFileSync(join(__dirname, '..', 'src', 'background', 'runner.ts'), 'utf8');
  const start = SRC.indexOf("result = { ...result, mode: 'click' };");
  const branch = SRC.slice(start, SRC.indexOf('} catch (e) {', start));
  const code = branch.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  it('前提：切到的确实是 click 分支（不是 click_fallback 那段）', () => {
    expect(start).toBeGreaterThan(-1);
    expect(code).toContain('recordRunResult');
    expect(code).toContain('reportSuccessfulRun');
  });

  it('🔴 洞 A：失败时调 reportFailedRun（这行以前根本不存在）', () => {
    expect(code).toContain('reportFailedRun');
  });

  it('🔴 洞 A：上报结果写进 result.reported（界面那句话认它）', () => {
    expect(code).toContain('reported');
  });

  it('🔴 洞 B：挂了 0 字节校验（waitForDownloadValidation + emptyDownloadFailure）', () => {
    expect(code).toContain('waitForDownloadValidation');
    expect(code).toContain('emptyDownloadFailure');
  });

  it('🔴 洞 B 的克制：click 分支不做扩展名判定（expectedExt 传空串）', () => {
    expect(code).toMatch(/waitForDownloadValidation\(id, ''/);
  });

  it('🔴 分母传的是全部文件数，不是过滤后的 ids（不变量的另一半在调用处）', () => {
    expect(code).toMatch(/emptyDownloadFailure\(checks, all\.length\)/);
    expect(code).toMatch(/const ids = all\.filter\(id => id >= 0\)/);
  });

  it('🔴 洞 A 收口：runner.ts 里每个 reportFailedRun 调用都拿真实返回值（不再 fire-and-forget）', () => {
    // API 分支也有「1 小时内不重复上报」那道闸——被去重挡掉却说「已发回作者」，
    // 跟 click 那个谎是同一个，只是换了条路。所以全仓的调用点必须一个不落。
    const all = SRC.match(/reportFailedRun\(/g) ?? [];
    const awaited = SRC.match(/await reportFailedRun\(/g) ?? [];
    expect(all.length).toBeGreaterThanOrEqual(4); // 排队失败 / API / click / 兜底 catch
    expect(awaited.length).toBe(all.length);
    expect(SRC).not.toMatch(/reportFailedRun\(script, result\)\.catch\(\(\) => \{/);
  });

  it('🔴 异常按「没发出去」算，别把语义搞反', () => {
    const catches = SRC.match(/await reportFailedRun\(script, result\)\.catch\(\(\) => false\)/g) ?? [];
    expect(catches.length).toBe((SRC.match(/reportFailedRun\(/g) ?? []).length);
  });

  it('误导性注释「Legacy click replay」已经改掉（正因为它看着像死路，两个洞才没人发现）', () => {
    expect(SRC).not.toContain('Legacy click replay');
  });
});
