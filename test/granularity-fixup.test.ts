import { describe, it, expect } from 'vitest';
import { applyValuesToChains } from '../src/background/api-params';
import type { ApiChain, ApiParam } from '../src/shared/types';

function makeChain(bodyObj: unknown): ApiChain {
  return {
    submit: {
      requestId: 'r1',
      url: 'https://example.com/api/submit',
      method: 'POST',
      type: 'xmlhttprequest',
      startedAt: 0,
      bodyText: JSON.stringify(bodyObj),
      requestHeaders: [],
      responseStatus: 200,
      responseContentType: 'application/json',
      responseContentLength: 0,
      responseBodyTruncated: false,
    },
    polls: [],
    final: {
      requestId: 'r2',
      url: 'https://example.com/download.csv',
      method: 'GET',
      type: 'xmlhttprequest',
      startedAt: 0,
      requestHeaders: [],
      responseStatus: 200,
      responseContentType: 'text/csv',
      responseContentLength: 0,
      responseBodyTruncated: false,
    },
    downloadId: 1,
    downloadFilename: 'x.csv',
    confidence: 'high',
    reasons: [],
  };
}

const beginParam: ApiParam = {
  name: 'begin_date',
  type: 'date',
  chainIndex: 0,
  paths: ['/input/extra/startDate'],
  default: 'yesterday',
  sample: '2026-05-13',
};
const endParam: ApiParam = {
  name: 'end_date',
  type: 'date',
  chainIndex: 0,
  paths: ['/input/extra/endDate'],
  default: 'yesterday',
  sample: '2026-05-17',
};

describe('单天范围 → granularity 自动收缩', () => {
  it('小红书千帆 timeUnit：begin == end → SUMMARY → DAY', () => {
    const chain = makeChain({
      input: { extra: { startDate: '2026-05-13', endDate: '2026-05-17', timeUnit: 'SUMMARY' } },
    });
    const out = applyValuesToChains(
      [chain],
      [beginParam, endParam],
      { begin_date: '2026-05-23', end_date: '2026-05-23' },
    );
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.input.extra.startDate).toBe('2026-05-23');
    expect(body.input.extra.endDate).toBe('2026-05-23');
    expect(body.input.extra.timeUnit).toBe('DAY');
  });

  it('多天范围 → 不动 timeUnit', () => {
    const chain = makeChain({
      input: { extra: { startDate: '2026-05-13', endDate: '2026-05-17', timeUnit: 'SUMMARY' } },
    });
    const out = applyValuesToChains(
      [chain],
      [beginParam, endParam],
      { begin_date: '2026-05-20', end_date: '2026-05-24' },
    );
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.input.extra.timeUnit).toBe('SUMMARY');
  });

  it('单天但值不在收缩名单（如已经是 HOUR）→ 不动', () => {
    const chain = makeChain({
      input: { extra: { startDate: '2026-05-13', endDate: '2026-05-17', timeUnit: 'HOUR' } },
    });
    const out = applyValuesToChains(
      [chain],
      [beginParam, endParam],
      { begin_date: '2026-05-23', end_date: '2026-05-23' },
    );
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.input.extra.timeUnit).toBe('HOUR');
  });

  it('嵌套 array 里的 granularity 字段也能找到', () => {
    const chain = makeChain({
      input: {
        extra: { startDate: '2026-05-13', endDate: '2026-05-17' },
        blocks: [{ startDate: '2026-05-13', endDate: '2026-05-17', granularity: 'WEEK' }],
      },
    });
    const out = applyValuesToChains(
      [chain],
      [beginParam, endParam],
      { begin_date: '2026-05-23', end_date: '2026-05-23' },
    );
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.input.blocks[0].granularity).toBe('DAY');
  });

  it('字段名不是 granularity 类——不被误改', () => {
    const chain = makeChain({
      input: {
        extra: { startDate: '2026-05-13', endDate: '2026-05-17' },
        // category 字段碰巧值是 "WEEK" —— 不应该被改
        someUnrelatedCategory: 'WEEK',
      },
    });
    const out = applyValuesToChains(
      [chain],
      [beginParam, endParam],
      { begin_date: '2026-05-23', end_date: '2026-05-23' },
    );
    const body = JSON.parse(out[0].submit!.bodyText!);
    expect(body.input.someUnrelatedCategory).toBe('WEEK');
  });
});
