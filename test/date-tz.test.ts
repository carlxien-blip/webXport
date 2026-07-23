// 日期滚动锚定平台时区(Asia/Shanghai),不看运行机器 OS 本地时区。
//
// 根因(STATUS 2026-07-22 诊断 (C)):webXport 旧的日期引擎全用 new Date() + 本地 getter
// (=OS 时区)算"今天/昨天"。用户 OS 设在美国时,美西比北京落后 ~15h,在北京白天那段
// (北京 00:00–~16:00)美国 OS 日期还停在【前一天】→ 算出的"昨天"比北京的昨天又老一天
// → 去 alimama(北京时间平台)要错误的更旧那天 → 抓不到正确 n-1。
//
// 修法:所有"今天/昨天/Nd_ago"解析改用 Intl 显式 timeZone(平台时区),与 OS 无关。
// 下面的断言在【任何 CI 机器时区】上都成立——这本身就是"锚平台时区"的证明:旧的
// OS-本地实现在美西 CI 上会得到不同(错)结果,新实现恒定得到北京日期。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { resolveValues, resolveExpression, applyValuesToChains } from '../src/background/api-params';
import type { ApiParam, ApiChain } from '../src/shared/types';

function bjParts(epochMs: number): { date: string; time: string } {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(epochMs));
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(epochMs));
  return { date, time };
}

const beginParam: ApiParam = {
  name: 'begin_date', type: 'date', chainIndex: 0, paths: ['/startTime'],
  default: 'yesterday', sample: '2026-07-01',
};

function dashed(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

describe('日期滚动锚定平台时区(Asia/Shanghai),不看 OS 本地时区', () => {
  afterEach(() => vi.useRealTimers());

  it('跨日窗口:瞬间在美国还是前一天,昨天仍解析成【北京的昨天】(而不是美国昨天再减一天)', () => {
    // 2026-07-22T02:00:00Z = 北京 07-22 10:00 = America/Los_Angeles 07-21 19:00
    // 北京昨天 = 07-21;旧的看 OS 本地(美西)会得 07-20(=错一天)。
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T02:00:00Z'));
    expect(resolveValues([beginParam], { begin_date: 'yesterday' })).toEqual({ begin_date: '2026-07-21' });
  });

  it('today / 2d_ago 同样锚北京民用日期', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T02:00:00Z')); // 北京 07-22
    expect(resolveValues([{ ...beginParam, default: 'today' }], {})).toEqual({ begin_date: '2026-07-22' });
    expect(resolveValues([{ ...beginParam, default: '2d_ago' }], {})).toEqual({ begin_date: '2026-07-20' });
  });

  it('北京当地深夜(此刻美国也已同一天):昨天 = 07-21,与跨日窗口结果一致(无歧义)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T15:00:00Z')); // 北京 07-22 23:00
    expect(resolveValues([beginParam], { begin_date: 'yesterday' })).toEqual({ begin_date: '2026-07-21' });
  });

  it('不变式 + no-op 证明:resolveExpression("today") 恒等于此刻 Asia/Shanghai 的民用日期', () => {
    // 用真实时钟。无论 CI 机器 OS 时区是什么,结果都必须 = 北京今天。
    // 推论:若 CI 机器【本就在北京时区】,本地日期 == 北京日期 == 输出 → 与旧实现逐字节一致(no-op)。
    const bjToday = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    expect(dashed(resolveExpression('today'))).toBe(bjToday);
  });

  it('显式字面日期(YYYY-MM-DD)原样透传,不受时区影响', () => {
    expect(resolveValues([beginParam], { begin_date: '2026-06-15' })).toEqual({ begin_date: '2026-06-15' });
  });

  it('unix 型日期:注入值锚【平台时区午夜】(不是 OS 本地午夜),并保留 sample 的当日时刻', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-22T02:00:00Z')); // 北京 07-22
    // sample = 北京 2026-07-01 00:00:00(= UTC 2026-06-30 16:00) → 当日时刻 00:00:00
    const sampleSec = Math.floor(Date.UTC(2026, 5, 30, 16, 0, 0) / 1000);
    const chain: ApiChain = {
      submit: { url: 'https://x.com/s', method: 'POST', bodyText: JSON.stringify({ from: sampleSec }) },
      polls: [],
      final: { url: 'https://x.com/f' },
    } as unknown as ApiChain;
    const param: ApiParam = {
      name: 'begin_date', type: 'date_unix_s', chainIndex: 0, paths: ['/from'],
      default: 'today', sample: String(sampleSec),
    };
    const out = applyValuesToChains([chain], [param], resolveValues([param], {}));
    const injected = JSON.parse(out[0].submit!.bodyText!).from as number;
    const { date, time } = bjParts(injected * 1000);
    expect(date).toBe('2026-07-22'); // 滚到北京今天
    expect(time).toBe('00:00:00');   // 平台时区午夜(sample 的当日时刻),不是美西午夜
  });
});
