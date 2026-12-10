import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Script } from '../src/shared/types';

const mocks = vi.hoisted(() => ({
  replay: vi.fn(), record: vi.fn(), deliver: vi.fn(), settings: vi.fn(),
  reportFailure: vi.fn(), reportSuccess: vi.fn(), createTab: vi.fn(),
}));
vi.mock('../src/background/storage', () => ({ recordRunResult: mocks.record }));
vi.mock('../src/background/api-replay', () => ({ replayApiChain: mocks.replay }));
vi.mock('../src/background/inject', () => ({
  deliverToFrame: mocks.deliver, resolveFrameId: async () => undefined,
}));
vi.mock('../src/background/platform-report', () => ({
  readSettings: mocks.settings, reportFailedRun: mocks.reportFailure,
  reportSuccessfulRun: mocks.reportSuccess,
  reportSuccessRunForResolution: async () => {}, reportNewPlatformCandidate: async () => {},
  pingUsageEvent: async () => {},
}));
vi.mock('../src/background/background-tab', () => ({
  createBackgroundTab: mocks.createTab, closeBackgroundWindowIfOwned: async () => {},
}));
vi.mock('../src/background/update-check', () => ({ getUpdateState: async () => null }));
vi.mock('../src/background/downloads', () => ({
  waitForDownloadValidation: async () => ({ ok: true }), emptyDownloadFailure: () => null,
}));

const { runScript, handleContentMessage, noteDownload, getRunState, abortRun } = await import('../src/background/runner');

function script(withParams = true): Script {
  const request = {
    requestId: 'recorded', type: 'xmlhttprequest', startedAt: 1,
    method: 'POST', url: 'https://one.alimama.com/export',
    bodyText: '{"begin":"2026-12-09","end":"2026-12-09"}',
  };
  return {
    id: 'report', name: '测试报表', targetUrl: 'https://one.alimama.com/report',
    steps: [{ kind: 'click', recordedAt: 1, selector: {
      css: '#export', xpath: '', textContent: '导出', tagName: 'BUTTON', attributes: {},
    } }],
    schedule: { timeOfDay: '' }, archive: { folderName: 'report' },
    runs: [], createdAt: 1, updatedAt: 1,
    apiChains: [{ downloadId: 1, downloadFilename: 'report.csv', submit: request,
      polls: [], final: { ...request, method: 'GET', url: 'https://files.example/report.csv' },
      confidence: 'high', reasons: [] }],
    apiParams: withParams ? ['begin', 'end'].map(key => ({
      name: `${key}_date`, type: 'date', chainIndex: 0, paths: [`/${key}`],
      sample: '2026-12-09', default: 'yesterday',
    })) : [],
  } as Script;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T01:00:00Z'));
  vi.clearAllMocks();
  mocks.settings.mockResolvedValue({ apiReplayEnabled: true });
  mocks.replay.mockResolvedValue({ ok: false, error: 'submit HTTP 403' });
  mocks.record.mockResolvedValue(undefined);
  mocks.deliver.mockResolvedValue(undefined);
  mocks.reportFailure.mockResolvedValue(true);
  mocks.reportSuccess.mockResolvedValue(null);
  mocks.createTab.mockImplementation(async (url: string) => ({ id: 12, url, status: 'complete' }));
  vi.stubGlobal('chrome', {
    tabs: {
      query: async () => [], get: async () => ({ id: 12, status: 'complete' }),
      onUpdated: { addListener() {}, removeListener() {} },
    },
    downloads: {
      download: vi.fn(async () => { noteDownload('report/report.csv', 'report.csv', 1); return 1; }),
      search: async () => [{ id: 1, filename: '/Downloads/report.csv', state: 'complete', fileSize: 120 }],
    },
    scripting: { executeScript: async () => [] },
  });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('指定日期与实际导出必须一致', () => {
  it('指定历史日期，API 被拒绝 → 明确失败，绝不再点击生成默认七天报表', async () => {
    const result = await runScript(script(), { begin_date: '2026-11-25', end_date: '2026-12-09' });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('未改用页面默认日期');
    expect(result.error).toContain('submit HTTP 403');
    expect(result.mode).toBe('api');
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledWith('report', expect.objectContaining({ status: 'failed' }));
    expect(mocks.reportSuccess).not.toHaveBeenCalled();
  });

  it('定时任务使用滚动日期默认值，API 失败也不能改为点击默认区间', async () => {
    const result = await runScript(script());
    expect(result.status).toBe('failed');
    expect(result.error).toContain('未改用页面默认日期');
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('用户选择点击方式时，传入日期必须在打开页面之前被拒绝', async () => {
    const s = { ...script(), replayMode: 'click' as const };
    const result = await runScript(s, { begin_date: '2026-12-01' });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('无法应用你指定的日期参数');
    expect(mocks.createTab).not.toHaveBeenCalled();
    expect(mocks.replay).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledTimes(1);
  });

  it('日期参数名写错不能被静默忽略后导出默认日期', async () => {
    const result = await runScript(script(), { start_date: '2026-12-01' });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('不支持日期参数：start_date');
    expect(mocks.createTab).not.toHaveBeenCalled();
    expect(mocks.replay).not.toHaveBeenCalled();
  });

  it('API 正常：提交日期已替换，文件和模式如实返回', async () => {
    mocks.replay.mockResolvedValue({ ok: true, url: 'https://files.example/report.csv' });
    const result = await runScript(script(), { begin_date: '2026-11-25', end_date: '2026-12-09' });
    const chain = mocks.replay.mock.calls[0][1];
    expect(JSON.parse(chain.submit.bodyText)).toEqual({ begin: '2026-11-25', end: '2026-12-09' });
    expect(result).toMatchObject({ status: 'success', mode: 'api', downloadedFiles: ['report/report.csv'] });
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});

describe('导出成功必须有文件', () => {
  it('API 返回下载地址但没有实际下载记录 → 失败，不能报成功', async () => {
    mocks.replay.mockResolvedValue({ ok: true, url: 'https://files.example/report.csv' });
    vi.mocked(chrome.downloads.download).mockResolvedValue(1);
    const result = await runScript(script());
    expect(result.status).toBe('failed');
    expect(result.error).toContain('未下载到文件');
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.reportSuccess).not.toHaveBeenCalled();
  });

  it('点击步骤结束但整个等待窗口没有文件 → 失败，并写入历史和轮询结果', async () => {
    const pending = runScript({ ...script(false), replayMode: 'click' });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.deliver).toHaveBeenCalledOnce();
    handleContentMessage({ type: 'replay/complete' });
    await vi.advanceTimersByTimeAsync(180_001);
    const result = await pending;
    expect(result.status).toBe('failed');
    expect(result.error).toContain('未下载到文件');
    expect(result.error).toContain('避免重复提交');
    expect(mocks.record).toHaveBeenCalledWith('report', expect.objectContaining({ status: 'failed' }));
    expect(getRunState()).toMatchObject({ running: false, lastRun: { status: 'failed', mode: 'click' } });
    expect(mocks.reportSuccess).not.toHaveBeenCalled();
  });

  it('无需日期参数的脚本仍能点击回退，拿到文件后才成功', async () => {
    const pending = runScript(script(false));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.deliver).toHaveBeenCalledOnce();
    handleContentMessage({ type: 'replay/complete' });
    noteDownload('report/report.csv', 'report.csv', 1);
    await vi.advanceTimersByTimeAsync(180_001);
    expect(await pending).toMatchObject({ status: 'success', mode: 'click_fallback', downloadedFiles: ['report/report.csv'] });
  });

  it('被用户中止的运行保持中止，不改成无文件失败', async () => {
    const pending = runScript({ ...script(false), replayMode: 'click' });
    await vi.advanceTimersByTimeAsync(0);
    await abortRun();
    const result = await pending;
    expect(result.status).toBe('aborted');
    expect(result.error).toBe('用户中止');
  });
});
