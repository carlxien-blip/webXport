import test from 'node:test';
import assert from 'node:assert/strict';

process.env.WEBXPORT_MCP_PORT = '7675';
process.env.WEBXPORT_CONNECT_WAIT_MS = '1500';
const { bridge } = await import('../dist/ws-bridge.js');
const { handleTool } = await import('../dist/tools.js');
const { default: WebSocket } = await import('ws');

await bridge.init();
let outcome;
const script = {
  id: 'report', name: 'report', targetUrl: 'https://one.alimama.com/report',
  schedule: { timeOfDay: '' }, archive: { folderName: 'report' }, steps: [], runs: [], apiParams: [],
};
const extension = new WebSocket('ws://127.0.0.1:7675');
extension.on('message', raw => {
  const msg = JSON.parse(raw.toString());
  if (msg.type === 'webxport-server-hello') {
    extension.send(JSON.stringify({ type: 'webxport-client-hello', connectionId: 'outcome-test', profileId: '' }));
  } else if (msg.type === 'rpc') {
    let result;
    if (msg.method === 'list_scripts') result = [script];
    else if (msg.method === 'get_runs') result = { runs: [outcome] };
    else if (msg.method === 'get_run_status') result = { running: false, lastRun: { scriptName: 'report', ...outcome } };
    else result = outcome;
    extension.send(JSON.stringify({ type: 'rpc-reply', id: msg.id, result }));
  }
});
test.after(() => { extension.terminate(); bridge.closeForTest(); });

test.beforeEach(() => {
  outcome = {
    startedAt: 1, endedAt: 2, status: 'success', mode: 'api',
    downloadedFiles: ['report/report.csv'], downloadedPaths: ['/actual-downloads/report.csv'],
  };
});

test('run_script 返回实际运行方式与真实文件路径，点击回退不能伪装成 API', async () => {
  outcome.mode = 'click_fallback';
  const result = await handleTool('run_script', { name: 'report' });
  assert.equal(result.mode, 'click_fallback');
  assert.deepEqual(result.files, ['/actual-downloads/report.csv']);
});

test('日期请求失败的错误完整交给 AI，不能转换成成功', async () => {
  outcome = { ...outcome, status: 'failed', downloadedFiles: [], downloadedPaths: [],
    error: '未能按请求的日期导出，已停止，未改用页面默认日期。原始错误：submit HTTP 403' };
  const result = await handleTool('run_script', { name: 'report', params: { begin_date: '2026-11-25' } });
  assert.equal(result.status, 'failed');
  assert.equal(result.mode, 'api');
  assert.match(result.error, /submit HTTP 403/);
  assert.deepEqual(result.files, []);
});

test('get_runs 与后台运行轮询都保留实际运行方式', async () => {
  outcome.mode = 'click_fallback';
  const runs = await handleTool('get_runs', { name: 'report' });
  assert.equal(runs[0].mode, 'click_fallback');
  const state = await handleTool('get_run_status', {});
  assert.equal(state.running, false);
  assert.equal(state.lastRun.mode, 'click_fallback');
});
