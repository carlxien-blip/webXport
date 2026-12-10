import test from 'node:test';
import assert from 'node:assert/strict';

// 使用真实的生产等待窗口，端口在扩展扫描范围之外。
delete process.env.WEBXPORT_CONNECT_WAIT_MS;
process.env.WEBXPORT_MCP_PORT = '7674';
const { bridge } = await import('../dist/ws-bridge.js');
const { default: WebSocket } = await import('ws');
let extension;
let connecting;
test.after(() => {
  clearTimeout(connecting);
  extension?.terminate();
  bridge.closeForTest();
});

test('冷启动等待覆盖三十秒扫描周期，仍由同一次调用等到扩展并执行', async () => {
  await bridge.init();
  const pending = bridge.callAll('list_scripts', {});
  connecting = setTimeout(() => {
    extension = new WebSocket('ws://127.0.0.1:7674');
    extension.on('message', raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'webxport-server-hello') {
        extension.send(JSON.stringify({ type: 'webxport-client-hello', connectionId: 'cold-test', profileId: '' }));
      } else if (msg.type === 'rpc') {
        extension.send(JSON.stringify({ type: 'rpc-reply', id: msg.id, result: ['report'] }));
      }
    });
  }, 31_000);
  const results = await pending;
  assert.deepEqual([...results.values()], [{ ok: true, result: ['report'] }]);
});
