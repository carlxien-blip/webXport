// 「拉到旧数据」检测换证据源(2026-08-06)。
//
// 老写法 `runner.ts` 把 **替换后的 URL** 喂给 detectStaleExport 当证据，而替换后的
// URL 里必然含我们请求的日期 → `api-params.ts` 的「found 里有一个等于 requested 就
// 放行」提前 return null → **凡是把日期写在 URL 里的平台，这道保护永久失效**。
// 同一句里还把 `chain.downloadFilename`(录制时的名字)也当证据——那个带的是**录制
// 那天**的日期，拿它判会每次换日期都误报。
//
// 新证据 = **平台自己给的下载文件名**(Chrome 从 Content-Disposition 拿到、被我们
// 改名前的那个)。它是唯一能说明「这次真拿到了什么」的东西。
//
// 🔴 本文件的重点不是「抓得住什么」，而是**不该报的没报**——狼来了喊多了，真出事
// 时没人信。所以下面误报组的用例比命中组多。
//
// 夹具来自那个 1688 用户 08-05 的真实运行日志(error_reports payload)：
//   录制名   : 【生意参谋】客户整体概览_核心指标2026-05-30_2026-05-30.xls
//   请求     : begin=2026-07-06 end=2026-08-04
//   平台真给 : 【生意参谋】客户整体概览_核心指标2026-08-04_2026-08-04.xls
// → 那次其实**拿对了**数据。按录制名判 = 一次误报，这就是为什么证据必须是平台给的名字。

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { detectStaleDelivery } from '../src/background/api-params';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** 那次真实运行的请求参数。 */
const REQ_1688 = { begin_date: '2026-07-06', end_date: '2026-08-04' };

describe('命中：确凿的旧数据才报', () => {
  it('🔴 1688 形态：要 7-8 月，平台给回 2026-05-30 的文件', () => {
    const s = detectStaleDelivery(REQ_1688, '【生意参谋】客户整体概览_核心指标2026-05-30_2026-05-30.xls');
    expect(s).not.toBeNull();
    expect(s!.found).toEqual(['2026-05-30']);
    expect(s!.requested).toEqual(['2026-07-06', '2026-08-04']);
  });

  it('紧凑 YYYYMMDD 双日期也认', () => {
    expect(detectStaleDelivery({ begin_date: '2026-08-01', end_date: '2026-08-05' }, 'report_20260530_20260530.xls'))
      .not.toBeNull();
  });

  it('Shopee 下划线区间格式：要 8 月，给回 5 月', () => {
    expect(detectStaleDelivery({ begin_date: '2026-08-01', end_date: '2026-08-05' }, 'orders_2026_05_13-2026_05_16.csv'))
      .not.toBeNull();
  });

  it('京东那类：区间两端都比请求早', () => {
    expect(detectStaleDelivery({ begin_date: '2026-06-05', end_date: '2026-06-05' }, '京准通日报_2026-06-02_2026-06-02_all.xlsx'))
      .not.toBeNull();
  });
});

describe('🔴 不误报（重点）', () => {
  it('08-05 那次真实运行：平台给的名字是 2026-08-04（= 请求的 end）→ 判 OK', () => {
    expect(detectStaleDelivery(REQ_1688, '【生意参谋】客户整体概览_核心指标2026-08-04_2026-08-04.xls')).toBeNull();
  });

  it('同一条脚本的录制名(2026-05-30)如果被误当证据就会误报——所以证据只能是平台给的名字', () => {
    // 这条用来把「危险」显式钉住：同样的串，作为**平台给的名字**时确实判 stale(上面那组)，
    // 所以调用方绝不能把 chain.downloadFilename 传进来。结构锁在最后一组。
    expect(detectStaleDelivery(REQ_1688, '【生意参谋】客户整体概览_核心指标2026-05-30_2026-05-30.xls')).not.toBeNull();
  });

  it('天猫自定义取数：文件名只有一个「生成时间戳」→ 不判（单个日期不算数据区间）', () => {
    expect(detectStaleDelivery({ begin_date: '2026-06-10', end_date: '2026-06-10' }, '自定义取数_20260607.xlsx')).toBeNull();
    expect(detectStaleDelivery({ begin_date: '2026-06-10', end_date: '2026-06-10' }, '报表_2026-06-07.xlsx')).toBeNull();
  });

  it('平台用区间里的某一天命名（30 天区间里的中间日期）→ 不判', () => {
    expect(detectStaleDelivery(REQ_1688, '流量概况_2026-07-20_2026-07-25.xlsx')).toBeNull();
  });

  it('文件名日期比请求更新（生成日在后）→ 永远不判，跟老规矩一致', () => {
    expect(detectStaleDelivery(REQ_1688, '流量概况_2026-08-10_2026-08-10.xlsx')).toBeNull();
  });

  it('一新一旧混着 → 不判（拿不准一律 OK）', () => {
    expect(detectStaleDelivery(REQ_1688, 'x_2026-05-30_2026-09-09.xlsx')).toBeNull();
  });

  it('有一个日期正好等于请求的某一天 → 不判', () => {
    expect(detectStaleDelivery(REQ_1688, 'x_2026-05-30_2026-08-04.xlsx')).toBeNull();
  });

  it('文件名压根不带日期 → 优雅降级判 OK（真的验不了）', () => {
    expect(detectStaleDelivery(REQ_1688, 'export.xlsx')).toBeNull();
    expect(detectStaleDelivery(REQ_1688, '下载')).toBeNull();
    expect(detectStaleDelivery(REQ_1688, '')).toBeNull();
  });

  it('文件名只有一个旧日期 → 不判（≥2 个 token 才算区间）', () => {
    expect(detectStaleDelivery({ begin_date: '2026-08-01', end_date: '2026-08-05' }, '报表_2026-05-30.xlsx')).toBeNull();
  });

  it('脚本没有日期参数（resolvedValues 里没有 YYYY-MM-DD）→ 不判', () => {
    expect(detectStaleDelivery({}, 'x_2026-05-30_2026-05-30.xlsx')).toBeNull();
    expect(detectStaleDelivery({ shop_id: '12345678' }, 'x_2026-05-30_2026-05-30.xlsx')).toBeNull();
  });

  it('长数字 ID / 时间戳不会被当成日期', () => {
    // 13 位毫秒戳、9 位数字都不该被抠成日期 → 没有 ≥2 个 token → 不判
    expect(detectStaleDelivery(REQ_1688, 'task_1780000000000_202605301.xlsx')).toBeNull();
  });

  it('年份越界（2019 / 2031）不算日期', () => {
    expect(detectStaleDelivery(REQ_1688, 'x_2019-05-30_2019-05-31.xlsx')).toBeNull();
  });

  it('单日请求 + 平台按那天命名 → 不判', () => {
    expect(detectStaleDelivery({ begin_date: '2026-08-05', end_date: '2026-08-05' }, '流量_2026-08-05_2026-08-05.xls')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────
// 结构锁：调用点喂进去的必须是产物侧证据
//
// 判据再对，调用点喂错东西照样白搭（这次的 bug 就是这么来的）。runner.ts 那两处
// 是 chrome 强耦合的异步流程，按 frozen-url.test.ts / run-gate.test.ts 的先例扫源码锁。
// ─────────────────────────────────────────────────────────────
describe('调用点结构锁（runner.ts / downloads.ts）', () => {
  const RUNNER = readFileSync(join(__dirname, '..', 'src', 'background', 'runner.ts'), 'utf8');
  const DOWNLOADS = readFileSync(join(__dirname, '..', 'src', 'background', 'downloads.ts'), 'utf8');
  const code = (src: string) => src.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  it('detectStaleExport 不再拿录制文件名当证据（`filename + \' \' +` 没了）', () => {
    expect(code(RUNNER)).not.toMatch(/detectStaleExport\(\s*resolvedValues\s*,\s*filename/);
  });

  it('detectStaleExport 只喂运行时拿到的下载 URL，且用 isMultiStepChain 收窄', () => {
    const c = code(RUNNER);
    expect(c).toMatch(/detectStaleExport\(resolvedValues, urlForDownload \?\? ''\)/);
    expect(c).toMatch(/const isMultiStepChain = !!chain\.submit \|\| chain\.polls\.length > 0/);
    expect(c).toMatch(/isSycmFetchDataChain\(chain\) \|\| !isMultiStepChain/);
  });

  it('downloads.ts 把平台给的原始文件名交给 noteDownload', () => {
    const c = code(DOWNLOADS);
    expect(c).toMatch(/const deliveredName = item\.filename\.split/);
    // 第三个参数是 2026-08-06 补的 download id（click 路径回查 0 字节用），
    // 这里只锁「deliveredName 排第二位」，别把后面加参数一起锁死。
    expect(c).toMatch(/noteDownload\(filename, deliveredName[,)]/);
    // 归档改名逻辑仍然基于 origBase（不许被顺手改掉）
    expect(c).toMatch(/let origBase = deliveredName/);
  });

  it('runner.ts 用 deliveredNames 跑 detectStaleDelivery，且照旧跳过天猫自定义取数', () => {
    const c = code(RUNNER);
    expect(c).toMatch(/detectStaleDelivery\(resolvedValues, delivered\[k\]\)/);
    expect(c).toMatch(/isSycmFetchDataChain\(chain\)\) continue/);
  });
});
