// 读表脚本身份判别(Bug B:read-table 脚本不套下载录制警告、走读表文案)。
// isReadTableScript = DiagnosisCard/卡片文案 是否走读表分支的闸;不误伤下载脚本。

import { describe, it, expect } from 'vitest';
import { isReadTableScript, isReadTableRun } from '../src/shared/read-table';
import type { Script, RunResult, Step } from '../src/shared/types';

function script(steps: Step[]): Script {
  return {
    id: 's', name: '商品排行', targetUrl: 'https://sycm.taobao.com/cc/item_rank',
    steps, archive: { folderName: 'x' }, schedule: { timeOfDay: '' },
    createdAt: 0, updatedAt: 0, runs: [],
  };
}
function run(partial: Partial<RunResult>): RunResult {
  return { status: 'success', startedAt: 0, endedAt: 1, downloadedFiles: [], ...partial };
}

const readStep: Step = { kind: 'read-table', selector: { css: '', xpath: '', textContent: null, tagName: 'div', attributes: {} }, recordedAt: 0 };
const clickStep: Step = { kind: 'click', selector: { css: 'a', xpath: '//a', textContent: '导出', tagName: 'a', attributes: {} }, recordedAt: 0 };

describe('isReadTableScript', () => {
  it('含 read-table step → 读表脚本', () => {
    expect(isReadTableScript(script([clickStep, readStep]))).toBe(true);
  });
  it('🔴 只有 click/下载步骤 → 不是读表脚本(下载脚本文案不回归)', () => {
    expect(isReadTableScript(script([clickStep]))).toBe(false);
  });
});

describe('isReadTableRun', () => {
  it('成功产 .txt(渲染文本)→ 读表 run', () => {
    expect(isReadTableRun(run({ status: 'success', downloadedFiles: ['商品排行_20260723.txt'] }))).toBe(true);
  });
  it('🔴 成功产 .csv/.xlsx → 不是读表(下载脚本不误伤)', () => {
    expect(isReadTableRun(run({ status: 'success', downloadedFiles: ['报表.xlsx'] }))).toBe(false);
  });
  it('失败错误串是读表专属 → 读表 run', () => {
    expect(isReadTableRun(run({ status: 'failed', error: '标记的表格里没读到任何渲染文本 | 诊断...' }))).toBe(true);
  });
  it('🔴 失败错误是下载类(登录过期等)→ 不是读表', () => {
    expect(isReadTableRun(run({ status: 'failed', error: 'submit HTTP 403 SERVER_FORBIDDEN' }))).toBe(false);
  });
});
