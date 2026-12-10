import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/background/storage', () => ({ listScripts: async () => [], patchScript: vi.fn() }));
vi.mock('../src/background/runner', () => ({ runScript: vi.fn(), getRunState: vi.fn() }));
vi.mock('../src/background/scheduler', () => ({ scheduleScript: vi.fn(), unscheduleScript: vi.fn() }));
vi.mock('../src/background/license', () => ({ isMcpAllowed: async () => true }));
vi.mock('../src/background/log-buffer', () => ({ getRecentLogs: () => [] }));
vi.mock('../src/background/profile', () => ({ getProfile: async () => ({ id: 'test', label: 'test' }) }));
vi.mock('../src/background/device-id', () => ({ getOrCreateDeviceId: async () => 'test-connection' }));

let online = false;
let replyToPing = true;
let hangingPorts = false;
let sockets: FakeSocket[];
let alarm: { periodInMinutes: number } | undefined;
let onAlarm: (a: { name: string }) => void;
let alarmTimer: ReturnType<typeof setInterval> | undefined;

class FakeSocket {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  listeners = new Map<string, Array<(e: { data?: string }) => void>>();
  sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: string) {
    sockets.push(this);
    queueMicrotask(() => {
      if (online && url.endsWith(':7665')) {
        this.readyState = FakeSocket.OPEN;
        this.emit('message', { data: JSON.stringify({ type: 'webxport-server-hello', version: 'test' }) });
      } else if (!hangingPorts) this.close();
    });
  }
  addEventListener(name: string, callback: (e: { data?: string }) => void) {
    const callbacks = this.listeners.get(name) ?? [];
    callbacks.push(callback);
    this.listeners.set(name, callbacks);
  }
  emit(name: string, event = {}) {
    for (const callback of this.listeners.get(name) ?? []) callback(event);
  }
  send(raw: string) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    if (msg.type === 'ping' && replyToPing) queueMicrotask(() => this.emit('message', { data: '{"type":"pong"}' }));
  }
  close() {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    queueMicrotask(() => this.emit('close'));
  }
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T01:00:00Z'));
  online = false; replyToPing = true; hangingPorts = false; sockets = []; alarm = undefined;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ version: 'test' }) },
    storage: { local: { get: async () => ({}) } },
    alarms: {
      get: async () => alarm,
      create: vi.fn(async (_name: string, next: { periodInMinutes: number }) => {
        alarm = next;
        if (alarmTimer) clearInterval(alarmTimer);
        alarmTimer = setInterval(() => onAlarm({ name: 'webxport.mcp.scan' }), next.periodInMinutes * 60_000);
      }),
      onAlarm: { addListener: (callback: typeof onAlarm) => { onAlarm = callback; } },
    },
  });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('无需打开弹窗的连接恢复', () => {
  it('先扫描时没有服务，稍后服务启动 → 下次后台扫描自动注册高位端口', async () => {
    const bridge = await import('../src/background/mcp-bridge');
    await bridge.ensureMcpConnected();
    online = true;
    await vi.advanceTimersByTimeAsync(30_001);
    const state = await bridge.getMcpState();
    expect(state).toMatchObject({ connected: true, connectionCount: 1 });
    expect(sockets.some(s => s.sent.some(m => m.type === 'webxport-client-hello'))).toBe(true);
  });

  it('升级后把旧的一分钟扫描调整为三十秒，避免旧 alarm 残留', async () => {
    alarm = { periodInMinutes: 1 };
    const bridge = await import('../src/background/mcp-bridge');
    await bridge.ensureMcpConnected();
    expect(chrome.alarms.create).toHaveBeenCalledWith('webxport.mcp.scan', { periodInMinutes: 0.5 });
  });

  it('无响应端口并行探测，一轮最多等待一次探测超时，不串行等待十二次', async () => {
    hangingPorts = true;
    const bridge = await import('../src/background/mcp-bridge');
    let done = false;
    const scanning = bridge.ensureMcpConnected().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1_001);
    expect(done).toBe(true);
    await scanning;
    expect(sockets).toHaveLength(12);
  });

  it('已连过的服务重启 → 断开后自动重扫，连回同一个端口', async () => {
    online = true;
    const bridge = await import('../src/background/mcp-bridge');
    await bridge.ensureMcpConnected();
    const old = sockets.find(s => s.url.endsWith(':7665'))!;
    old.close();
    await vi.advanceTimersByTimeAsync(2_001);
    expect(sockets.filter(s => s.url.endsWith(':7665'))).toHaveLength(2);
    expect(await bridge.getMcpState()).toMatchObject({ connected: true, connectionCount: 1 });
  });

  it('半开连接不回 pong → 后台主动清掉并重连，无需用户打开弹窗', async () => {
    online = true;
    const bridge = await import('../src/background/mcp-bridge');
    await bridge.ensureMcpConnected();
    await vi.advanceTimersByTimeAsync(20_001);
    const old = sockets.find(s => s.url.endsWith(':7665'))!;
    replyToPing = false;
    await vi.advanceTimersByTimeAsync(13_001);
    expect(old.readyState).toBe(FakeSocket.CLOSED);
    expect(sockets.filter(s => s.url.endsWith(':7665')).length).toBeGreaterThan(1);
  });

  it('旧连接的 close 事件晚到，不能清掉已经接替它的新连接', async () => {
    online = true;
    const bridge = await import('../src/background/mcp-bridge');
    await bridge.ensureMcpConnected();
    const old = sockets.find(s => s.url.endsWith(':7665'))!;
    old.readyState = FakeSocket.CLOSED;
    await vi.advanceTimersByTimeAsync(5_001);
    await bridge.ensureMcpConnected();
    old.emit('close');
    expect(await bridge.getMcpState()).toMatchObject({ connected: true, connectionCount: 1 });
    expect(sockets.filter(s => s.url.endsWith(':7665'))).toHaveLength(2);
  });
});
