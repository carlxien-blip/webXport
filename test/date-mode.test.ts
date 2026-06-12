import { describe, it, expect } from 'vitest';
import { isSycmAutoUpdateLocked, computeDateMode, hasRelativeDateButton } from '../src/shared/date-mode';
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

const clickStep = (text: string) =>
  ({ kind: 'click', selector: { css: '', xpath: '', textContent: text, tagName: 'button', attributes: {} }, recordedAt: 0 });

describe('hasRelativeDateButton', () => {
  it('点「昨天」按钮 → true', () => {
    expect(hasRelativeDateButton(script({ steps: [clickStep('昨天')] as any }))).toBe(true);
  });
  it('点「近7天 / 近30天」→ true', () => {
    expect(hasRelativeDateButton(script({ steps: [clickStep('近7天')] as any }))).toBe(true);
    expect(hasRelativeDateButton(script({ steps: [clickStep('最近30天')] as any }))).toBe(true);
  });
  it('日历格子数字「3」→ false（绝对日期）', () => {
    expect(hasRelativeDateButton(script({ steps: [clickStep('3')] as any }))).toBe(false);
  });
  it('长 tooltip 里恰好含「昨天」不误判（长度卡 10）', () => {
    expect(hasRelativeDateButton(script({ steps: [clickStep('点这里选择从昨天开始的自定义区间范围')] as any }))).toBe(false);
  });
});

describe('computeDateMode：四态阶梯', () => {
  const url = 'https://sycm.taobao.com/lyone/fetchData/createReport.json';
  const apiParams = [{ name: 'begin_date', type: 'date', paths: ['/startDate'], default: 'yesterday', sample: '2026-06-06' }] as any;
  const apiSuccess = [{ startedAt: 1, endedAt: 2, status: 'success', mode: 'api', downloadedFiles: [] }] as any;
  const clickSuccess = [{ startedAt: 1, endedAt: 2, status: 'success', mode: 'click_fallback', downloadedFiles: [] }] as any;

  it('天猫自动更新 + api 成功 → rolling（每天昨天，不是 flexible 也不是 fixed）', () => {
    const s = script({ apiParams, apiChains: [sycmSubmit(url, { isAutoUpdate: '1', autoUpdateCycle: 1 })] as any, runs: apiSuccess });
    expect(computeDateMode(s)).toBe('rolling');
  });
  it('固定日期录 + api 成功 → flexible（任意日期）', () => {
    const s = script({ apiParams, apiChains: [sycmSubmit(url, { isAutoUpdate: '0' })] as any, runs: apiSuccess });
    expect(computeDateMode(s)).toBe('flexible');
  });
  it('录了相对按钮、没 api 成功 → rolling（静态即可断定，不用跑）', () => {
    const s = script({ steps: [clickStep('昨天')] as any });
    expect(computeDateMode(s)).toBe('rolling');
  });
  it('api 成功但无日期字段 → fixed，不误标 flexible（无参数可传给 AI）', () => {
    const s = script({ runs: apiSuccess }); // 没 apiParams
    expect(computeDateMode(s)).toBe('fixed');
  });
  it('有日期字段、还没跑过 → unknown（先跑一次确认能不能任意调）', () => {
    const s = script({ apiParams });
    expect(computeDateMode(s)).toBe('unknown');
  });
  it('有日期字段、跑成功却走 click（API 路证伪）、又无相对按钮 → fixed 死锁', () => {
    const s = script({ apiParams, runs: clickSuccess });
    expect(computeDateMode(s)).toBe('fixed');
  });
  it('没日期字段、没相对按钮 → fixed 死锁', () => {
    const s = script({ steps: [clickStep('3')] as any });
    expect(computeDateMode(s)).toBe('fixed');
  });
});
