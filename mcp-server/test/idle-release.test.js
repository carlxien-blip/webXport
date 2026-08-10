// 端口方案 A「idle 释放 + 懒重绑」的行为测试(2026-08-10 Carl 拍,并入 0.3.8)。
// 背景:实测有挂 3-10 天不关的旧 AI 会话把端口池吃满(它们父进程活着,stdin
// 自杀救不了)。方案 = 空闲 30 分钟释放端口(只放端口不杀会话),下次 tool call
// 懒重绑抢口,配合 connect-wait 的等待窗口完成重连。
// 跑 dist 产物;env 缩短阈值;端口 7671 在扫描区间(7654-7665)之外,真扩展不掺和。
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.WEBXPORT_IDLE_RELEASE_MS = '1000';
process.env.WEBXPORT_CONNECT_WAIT_MS = '2000';
process.env.WEBXPORT_MCP_PORT = '7671';

const { bridge } = await import('../dist/ws-bridge.js');
const { default: WebSocket } = await import('ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 假扩展:hello 握手 + 对任何 rpc 回显;带自动重连开关(模拟扩展 close→重扫)。 */
function fakeExtension(onClosed) {
  const ws = new WebSocket('ws://127.0.0.1:7671');
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'webxport-server-hello') {
      ws.send(JSON.stringify({ type: 'webxport-client-hello', connectionId: 'idle-conn', profileId: '', profileLabel: '', version: 'test' }));
    } else if (m.type === 'rpc') {
      ws.send(JSON.stringify({ type: 'rpc-reply', id: m.id, result: { echo: m.method } }));
    }
  });
  ws.on('close', () => onClosed?.());
  ws.on('error', () => {});
  return ws;
}

let live = null;
test.after(() => {
  if (live) live.terminate();
  bridge.closeForTest();
});

test('空闲超阈值 → 端口释放 + 扩展连接被掐(会话进程本身不退)', async () => {
  await bridge.init();
  assert.equal(bridge.getPort(), 7671);
  let closed = false;
  live = fakeExtension(() => { closed = true; });
  await sleep(400);
  assert.ok(bridge.isConnected(), '前置:假扩展已连上');

  await sleep(2200); // 阈值 1s + 检查间隔(500ms)余量
  assert.equal(bridge.getPort(), -1, 'idle 后应释放端口(getPort=-1)');
  assert.ok(closed, '扩展侧连接应被掐掉(让它清连接表重扫)');
  assert.ok(!bridge.isConnected(), '连接表应清空');
  // 端口真的空出来了:别人能立刻绑上
  const { WebSocketServer } = await import('ws');
  const probe = new WebSocketServer({ host: '127.0.0.1', port: 7671 });
  await new Promise((res, rej) => { probe.once('listening', res); probe.once('error', rej); });
  await new Promise((res) => probe.close(res)); // 关干净再进下一条,别让懒重绑撞 EADDRINUSE
});

test('释放后来了 tool call → 懒重绑,扩展(扫描)连回后同一调用成功', async () => {
  const p = bridge.callAll('list_scripts', {});
  // 模拟扩展扫描:重绑后 500ms 连上
  setTimeout(() => { live = fakeExtension(); }, 500);
  const map = await p;
  assert.equal(bridge.getPort(), 7671, '懒重绑应回到同一个 env 端口');
  const out = [...map.values()][0];
  assert.equal(out.ok, true);
  assert.deepEqual(out.result, { echo: 'list_scripts' });
});

test('持续有 tool call 的会话不释放端口(零误杀)', async () => {
  // 先调后睡:上一条测试收尾到这里之间可能已经攒了几百毫秒空闲,先 touch 一把
  // 再进节奏。总时长 6×300ms = 1.8s > 阈值 1s,但每 300ms 都有调用 = 不该释放。
  for (let i = 0; i < 6; i++) {
    await bridge.callAll('get_run_status', {});
    assert.equal(bridge.getPort(), 7671, `第 ${i + 1} 次调用后端口仍在`);
    await sleep(300);
  }
  assert.ok(bridge.isConnected(), '活跃会话的连接不该被动过');
});
