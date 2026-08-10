// 「唤醒连接」等待窗口的行为测试（2026-08-10 调查修复）。
// 以前 callAll / callOne / call 在零连接时立刻抛「打开 popup 唤醒」——但扩展要靠
// 自己的扫描才连上来（popup 开着 ≤5s、关着最长 1 分钟 alarm），新会话首调 /
// 唤醒后立刻重试都会撞个正着。现在零连接先等 CONNECT_WAIT_MS 轮询连接表。
// 跑的是编译产物 dist/（npm test = build && node --test）。
import test from 'node:test';
import assert from 'node:assert/strict';

// 环境必须在 import dist 之前设好——CONNECT_WAIT_MS 在模块加载时读 env。
process.env.WEBXPORT_CONNECT_WAIT_MS = '1500';
process.env.WEBXPORT_MCP_PORT = '7670'; // 扫描区间 7654-7665 之外，真扩展不会掺和

const { bridge } = await import('../dist/ws-bridge.js');
const { default: WebSocket } = await import('ws');

await bridge.init();

/** 假扩展：hello 握手 + 对任何 rpc 回显 method。 */
function fakeExtension(connectionId = 'test-conn') {
  const ws = new WebSocket('ws://127.0.0.1:7670');
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'webxport-server-hello') {
      ws.send(JSON.stringify({
        type: 'webxport-client-hello',
        connectionId,
        profileId: '',
        profileLabel: '',
        version: 'test',
      }));
    } else if (m.type === 'rpc') {
      ws.send(JSON.stringify({ type: 'rpc-reply', id: m.id, result: { echo: m.method } }));
    }
  });
  return ws;
}

let ext = null;
test.after(() => {
  if (ext) ext.terminate();
  bridge.closeForTest();
});

test('零连接：等满窗口才抛，文案说清等了几秒（不再是立刻甩「打开 popup 唤醒」）', async () => {
  const t0 = Date.now();
  await assert.rejects(() => bridge.callAll('list_scripts', {}), /等了 \d+ 秒/);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 1400, `应等满 ~1.5s 才抛，实际 ${elapsed}ms`);
});

test('窗口内扩展连上来 → 同一个调用直接成功（新会话首调不再必死）', async () => {
  const p = bridge.callAll('get_run_status', {});
  setTimeout(() => { ext = fakeExtension(); }, 400); // 模拟扩展扫描在 400ms 后连上
  const map = await p;
  const outcomes = [...map.values()];
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].ok, true);
  assert.deepEqual(outcomes[0].result, { echo: 'get_run_status' });
});

test('已有连接时 callOne 不等待、直接走', async () => {
  const t0 = Date.now();
  const r = await bridge.callOne('test-conn', 'run_script', {});
  assert.deepEqual(r, { echo: 'run_script' });
  assert.ok(Date.now() - t0 < 1000, 'callOne 有连接时不该进等待循环');
});

test('callOne 指定的 Chrome 一直没来：等满窗口，报错带秒数 + 指名是那个 Chrome', async () => {
  const t0 = Date.now();
  await assert.rejects(
    () => bridge.callOne('ghost-conn', 'run_script', {}),
    /等了 \d+ 秒，对应的 Chrome/
  );
  assert.ok(Date.now() - t0 >= 1400);
});
