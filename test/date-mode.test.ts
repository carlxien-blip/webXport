import { describe, it, expect } from 'vitest';
import { isSycmAutoUpdateLocked, computeDateMode } from '../src/shared/date-mode';
import type { Script } from '../src/shared/types';

function script(partial: Partial<Script>): Script {
  return {
    id: 'x', name: 'x', targetUrl: 'https://sycm.taobao.com/x', steps: [],
    archive: { folderName: 'x' }, schedule: { timeOfDay: '' },
    createdAt: 0, updatedAt: 0, runs: [],
    ...partial,
  } as Script;
}

const sycmSubmit = (url: string, body: object) =>
  ({ submit: { url, method: 'POST', bodyText: JSON.stringify(body) }, polls: [], final: { url: '', method: 'GET' } });

describe('isSycmAutoUpdateLocked', () => {
  const url = 'https://sycm.taobao.com/lyone/fetchData/createReport.json';

  it('「昨天」按钮录的（isAutoUpdate=1 + autoUpdateCycle）→ 锁定', () => {
    const s = script({ apiChains: [sycmSubmit(url, { isAutoUpdate: '1', autoUpdateCycle: 1, startDate: '2026-06-06' })] as any });
    expect(isSycmAutoUpdateLocked(s)).toBe(true);
  });
  it('固定日期录的（isAutoUpdate=0、无 autoUpdateCycle）→ 不锁定', () => {
    const s = script({ apiChains: [sycmSubmit(url, { isAutoUpdate: '0', startDate: '2026-06-03' })] as any });
    expect(isSycmAutoUpdateLocked(s)).toBe(false);
  });
  it('非天猫链路即便有 isAutoUpdate 也不沾', () => {
    const s = script({ apiChains: [sycmSubmit('https://jdsz.jd.com/x', { isAutoUpdate: '1' })] as any });
    expect(isSycmAutoUpdateLocked(s)).toBe(false);
  });
});

describe('computeDateMode：自动更新模式即便有 apiParams 也判 fixed', () => {
  const url = 'https://sycm.taobao.com/lyone/fetchData/createReport.json';
  const apiParams = [{ name: 'begin_date', type: 'date', paths: ['/startDate'], default: 'yesterday', sample: '2026-06-06' }] as any;

  it('自动更新 + 有 api 成功 run → 仍 fixed（不被误判 flexible）', () => {
    const s = script({
      apiParams,
      apiChains: [sycmSubmit(url, { isAutoUpdate: '1', autoUpdateCycle: 1 })] as any,
      runs: [{ startedAt: 1, endedAt: 2, status: 'success', mode: 'api', downloadedFiles: [] }] as any,
    });
    expect(computeDateMode(s)).toBe('fixed');
  });
  it('固定日期 + api 成功 run → flexible', () => {
    const s = script({
      apiParams,
      apiChains: [sycmSubmit(url, { isAutoUpdate: '0' })] as any,
      runs: [{ startedAt: 1, endedAt: 2, status: 'success', mode: 'api', downloadedFiles: [] }] as any,
    });
    expect(computeDateMode(s)).toBe('flexible');
  });
});
