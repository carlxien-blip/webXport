import { listScripts, patchScript } from './storage';
import { runScript, getRunState } from './runner';
import { scheduleScript, unscheduleScript } from './scheduler';
import { isMcpAllowed } from './license';
import { URLS } from '../shared/api-base';
import { PRICING_SUMMARY } from '../shared/pricing';
import { getRecentLogs } from './log-buffer';
import { getProfile } from './profile';
import { getOrCreateDeviceId } from './device-id';
import type { LogEntry } from './log-buffer';
import type { Script, RunResult } from '../shared/types';

const HOST = '127.0.0.1';
/** 7654-7665 = 12 口（2026-08-10 从 6 扩到 12，与 mcp-server ws-bridge.ts 的
 *  PORT_RANGE_START/END 必须一致——两侧同趟发版，测试锁了对齐）。多出的 6 口
 *  每轮扫描代价 = 几个瞬时 connection refused，可忽略。 */
const PORT_RANGE = [7654, 7655, 7656, 7657, 7658, 7659, 7660, 7661, 7662, 7663, 7664, 7665];
const PROBE_TIMEOUT_MS = 1000;
const SCAN_ALARM = 'webxport.mcp.scan';
const SCAN_PERIOD_MIN = 0.5;
const SCAN_DEBOUNCE_MS = 5_000;
/** 心跳间隔。Chrome MV3 SW 闲置 30 秒就睡，睡了 WebSocket 也跟着断；WS 上有
 *  收/发消息会续 30s 生命。所以发包间隔必须 < 30s，留点 buffer 选 20s。
 *  新版 server 收到 ping 回 pong（老版忽略），扩展用 pong 判活。 */
const HEARTBEAT_INTERVAL_MS = 20_000;
/** 连续收不到 server 的 pong 超过这个时长 → 判定连接假死（半开 socket，例如电脑
 *  睡眠 / server 被杀但没收到 FIN），主动断开触发重连。只在 server 回过 pong 时
 *  启用——老版 server 不回 pong 则维持旧行为，零回归。 */
const PONG_TIMEOUT_MS = 50_000;

interface PoolEntry {
  ws: WebSocket;
  port: number;
  /** setInterval 句柄——连接关闭时清掉，避免泄漏 timer */
  heartbeatTimer: ReturnType<typeof setInterval>;
  /** server-hello 报上来的 mcp-server 版本——popup 用来跟扩展版本对比检测错位 */
  serverVersion?: string;
  /** 最近一次收到 server pong 的时间。pongSupported 为真时用于假死判定。 */
  lastPongAt: number;
  /** server 回过 pong 没。老版 server 不回 → 不启用假死断开，避免误杀健康连接。 */
  pongSupported: boolean;
}

const pool: Map<number, PoolEntry> = new Map();
let scanning = false;
let lastScanAt = 0;
/** 第一次收到 AI 发来的 RPC 调用的时间——onboarding step 3 → 4 用它判断
 *  "用户成功跑通了 AI 调用一次"。chrome.storage.local 持久化。 */
const FIRST_CALL_KEY = 'webxport.mcp.firstCallAt';

export async function ensureMcpConnected(): Promise<void> {
  await scheduleScanAlarm();
  await scanOnce();
}

/** popup onboarding 用：当前 MCP server 连接状态。不暴露具体端口号给 popup
 *  （内部实现细节；React DevTools 也看不到），仅给"有几个连接 + 首次被 AI 调过没"。 */
export async function getMcpState(): Promise<{
  connected: boolean;
  connectionCount: number;
  firstCallAt: number | null;
  serverVersions: string[];
}> {
  prunePool();
  probeStaleConnections();
  const openEntries = Array.from(pool.values()).filter(e => e.ws.readyState === WebSocket.OPEN);
  const openCount = openEntries.length;
  // 收集所有连接的 server 版本，去重；popup 拿去跟扩展自己版本对比
  const serverVersions = Array.from(new Set(
    openEntries.map(e => e.serverVersion).filter((v): v is string => !!v)
  ));
  const stored = await chrome.storage.local.get(FIRST_CALL_KEY);
  return {
    connected: openCount > 0,
    connectionCount: openCount,
    firstCallAt: (stored[FIRST_CALL_KEY] as number | undefined) ?? null,
    serverVersions,
  };
}

/** 内部 RPC dispatch 成功后调一次——onboarding step 3 → 4 用这个时间戳判断
 *  AI 真的调过一次。多次调用只记录第一次。本 SW 生命周期内一旦确认过，模块
 *  级 cached flag 短路掉后续 storage 读，省开销。 */
let firstCallCached: boolean | null = null;  // null=未查; true=已记录; false=未记录
async function markFirstCallIfAbsent(): Promise<void> {
  if (firstCallCached === true) return; // 本 SW 已确认过
  if (firstCallCached === null) {
    const stored = await chrome.storage.local.get(FIRST_CALL_KEY);
    firstCallCached = !!stored[FIRST_CALL_KEY];
    if (firstCallCached) return;
  }
  // firstCallCached === false → 写入
  await chrome.storage.local.set({ [FIRST_CALL_KEY]: Date.now() });
  firstCallCached = true;
  console.log('[webxport mcp] first AI call recorded — onboarding step 4 unlocked');
}

async function scheduleScanAlarm(): Promise<void> {
  const existing = await chrome.alarms.get(SCAN_ALARM);
  if (!existing || existing.periodInMinutes !== SCAN_PERIOD_MIN) {
    await chrome.alarms.create(SCAN_ALARM, { periodInMinutes: SCAN_PERIOD_MIN });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SCAN_ALARM) void scanOnce();
});

async function scanOnce(): Promise<void> {
  if (scanning) return;
  if (Date.now() - lastScanAt < SCAN_DEBOUNCE_MS) return;
  scanning = true;
  lastScanAt = Date.now();
  try {
    prunePool();
    probeStaleConnections();
    // 扫整个 PORT_RANGE——以前假设 MCP server 总是从低到高连续绑端口，遇到
    // 第一个 refused 就停。但实际多个 MCP client（Claude Desktop + Claude
    // Code）并发启动时可能跳过中间端口（7654 + 7656，中间 7655 空），导致
    // 高位端口的 server 永远连不上。代价就是每次 scan 多 2-3 条 error log，
    // 可接受。
    await Promise.all(PORT_RANGE.filter(port => !pool.has(port)).map(port => tryConnect(port)));
  } finally {
    scanning = false;
  }
}

function prunePool(): void {
  for (const [port, entry] of pool) {
    if (entry.ws.readyState !== WebSocket.OPEN) {
      clearInterval(entry.heartbeatTimer);
      pool.delete(port);
    }
  }
}

/** 后台扫描及 popup 读取状态时对每条连接补一发 ping：3 秒没等到新 pong 就按半开
 *  断掉重扫。电脑睡醒后的僵尸 socket（readyState 还是 OPEN、对面进程早没了）靠
 *  常规心跳要 50s 才判死，期间 popup 显示「已连接」与现实相反、端口还被占着不让
 *  重连——这里把「用户正看着 popup」的场景压到秒级。只对回过 pong 的 server 启用，
 *  口径与心跳假死判定一致（老版 server 不回 pong，不误杀）。 */
const STALE_PROBE_TIMEOUT_MS = 3_000;
function probeStaleConnections(): void {
  for (const [port, entry] of pool) {
    if (entry.ws.readyState !== WebSocket.OPEN || !entry.pongSupported) continue;
    const before = entry.lastPongAt;
    try { entry.ws.send(JSON.stringify({ type: 'ping' })); } catch { /* close 事件会兜 */ }
    setTimeout(() => {
      const cur = pool.get(port);
      if (cur !== entry || cur.ws.readyState !== WebSocket.OPEN) return; // 已被清/已换新连接
      if (cur.lastPongAt > before) return; // 3s 内回了 pong，健康
      console.warn('[webxport mcp] port', port, 'no pong in 3s — half-open, closing to reconnect');
      try { cur.ws.close(); } catch { /* noop */ }
      clearInterval(cur.heartbeatTimer);
      pool.delete(port);
      lastScanAt = 0;
      void scanOnce();
    }, STALE_PROBE_TIMEOUT_MS);
  }
}

function tryConnect(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://${HOST}:${port}`);
    } catch {
      resolve(false);
      return;
    }

    let confirmed = false;
    let settled = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (!ok && ws.readyState !== WebSocket.CLOSED) ws.close();
      resolve(ok);
    };

    const probeTimeout = setTimeout(() => settle(false), PROBE_TIMEOUT_MS);

    ws.addEventListener('message', (e) => {
      const data = typeof e.data === 'string' ? e.data : '';
      if (!confirmed) {
        clearTimeout(probeTimeout);
        try {
          const msg = JSON.parse(data);
          if (msg && msg.type === 'webxport-server-hello') {
            confirmed = true;
            // 起心跳保持 SW 活着 + WS 不被中间设备 NAT timeout 干掉 + 判活
            heartbeatTimer = setInterval(() => {
              const entry = pool.get(port);
              if (!entry || ws.readyState !== WebSocket.OPEN) return;
              // server 支持 pong 且太久没回 → 连接假死。主动断开 + 立刻重扫，
              // 让它重连到（重启后的）server，用户不用再手动退 Chrome。
              if (entry.pongSupported && Date.now() - entry.lastPongAt > PONG_TIMEOUT_MS) {
                console.warn('[webxport mcp] port', port, 'stale (no pong) — closing to force reconnect');
                try { ws.close(); } catch {}
                clearInterval(entry.heartbeatTimer);
                pool.delete(port);
                lastScanAt = 0;
                void scanOnce();
                return;
              }
              try { ws.send(JSON.stringify({ type: 'ping' })); } catch {}
            }, HEARTBEAT_INTERVAL_MS);
            const serverVersion = typeof msg.version === 'string' ? msg.version : undefined;
            pool.set(port, { ws, port, heartbeatTimer, serverVersion, lastPongAt: Date.now(), pongSupported: false });
            console.log('[webxport mcp] connected on port', port, 'server v' + (serverVersion ?? '?'));
            // 报上 Profile 身份——多 Profile MCP 架构需要服务端区分各路连接
            void sendClientHello(ws);
            settle(true);
            return;
          }
        } catch {}
        settle(false);
        return;
      }
      // confirmed：可能是 server 的 pong（心跳回执）或 AI 发来的 RPC 请求
      const entry = pool.get(port);
      if (entry) {
        try {
          const m = JSON.parse(data);
          if (m && m.type === 'pong') {
            entry.lastPongAt = Date.now();
            entry.pongSupported = true;
            return;
          }
        } catch {}
      }
      void onRpcMessage(ws, data);
    });

    ws.addEventListener('close', () => {
      clearTimeout(probeTimeout);
      if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
      if (confirmed) {
        const entry = pool.get(port);
        if (entry?.ws === ws) pool.delete(port);
        console.log('[webxport mcp] disconnected from port', port);
        // server 进程退出（AI 会话关了 / 重启）：2s 后重扫一次。新会话的 server 常常
        // 绑回同一个端口，先在 2s 后重试，不等下一次定时扫描。
        // 单次触发不循环；server 真没了就是一轮快速失败的探测，代价可忽略。
        setTimeout(() => {
          lastScanAt = 0;
          void scanOnce();
        }, 2000);
      } else {
        settle(false);
      }
    });

    ws.addEventListener('error', () => {
      // close will fire next; settle there
    });
  });
}

async function sendClientHello(ws: WebSocket): Promise<void> {
  try {
    const [profile, connectionId] = await Promise.all([getProfile(), getOrCreateDeviceId()]);
    if (ws.readyState !== WebSocket.OPEN) return;
    // connectionId（每个 Chrome / storage 唯一）是 bridge 连接表的 key——保证两个
    // 未命名 Chrome 也不会撞 key 互顶。profileId 只在用户起了店名时非空，纯做隔离
    // 过滤用。
    ws.send(
      JSON.stringify({
        type: 'webxport-client-hello',
        connectionId,
        profileId: profile.id,
        profileLabel: profile.label,
        version: chrome.runtime.getManifest().version,
      })
    );
  } catch (e) {
    console.warn('[webxport mcp] sendClientHello failed:', (e as Error).message);
  }
}

async function onRpcMessage(ws: WebSocket, data: string): Promise<void> {
  let msg: { type?: string; id?: number; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  if (msg.type !== 'rpc' || typeof msg.id !== 'number' || !msg.method) return;

  let result: unknown;
  let error: string | undefined;
  try {
    result = await dispatch(msg.method, msg.params ?? {});
  } catch (e) {
    error = (e as Error).message;
  }
  if (ws.readyState === WebSocket.OPEN) {
    const payload =
      error !== undefined
        ? { type: 'rpc-reply', id: msg.id, error }
        : { type: 'rpc-reply', id: msg.id, result };
    ws.send(JSON.stringify(payload));
  }
}

async function dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (!(await isMcpAllowed())) {
    throw new Error(`webXport MCP 需要有效 license（试用期内或已开通）。打开扩展 popup 查看状态，或到 ${URLS.purchase} 开通：${PRICING_SUMMARY}`);
  }
  const result = await dispatchInner(method, params);
  // 标 firstCallAt 放在 dispatch 成功之后——失败 RPC 不算"AI 真用过"（unknown method、
  // license 失败等场景）。fire-and-forget，记录失败不影响主流程。
  void markFirstCallIfAbsent();
  return result;
}

async function dispatchInner(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'list_scripts':
      return await rpcListScripts();
    case 'run_script':
      return await rpcRunScript(
        params.name as string,
        (params.waitForResult as boolean | undefined) ?? true,
        normalizeUserParams(params.params)
      );
    case 'get_runs':
      return await rpcGetRuns(params.name as string | undefined);
    case 'get_run_status':
      return rpcGetRunStatus();
    case 'set_schedule':
      return await rpcSetSchedule(params.name as string, params.timeOfDay as string | null | undefined);
    case 'update_script_params':
      return await rpcUpdateScriptParams(
        params.name as string,
        (params.params as Record<string, string> | undefined) ?? {}
      );
    case 'get_recent_logs':
      return rpcGetRecentLogs(
        params.limit as number | undefined,
        params.levels as LogEntry['level'][] | undefined
      );
    default:
      throw new Error(`未知方法: ${method}`);
  }
}

async function rpcListScripts(): Promise<Script[]> {
  // 剥 _debugPosts —— 那里面有订单响应体 / CSRF token 等敏感数据，不给 AI 看。
  // 即使 mcp-server 那侧 RawScript 不消费这字段，仍可能被 AI agent 序列化进 context。
  return (await listScripts()).map(stripDebugFields);
}

/** 一刀切剥掉所有"只对本地诊断有用"的字段。MCP / 任何要把 Script 暴露到
 *  扩展外的地方都要过一遍。 */
function stripDebugFields(s: Script): Script {
  const { _debugPosts: _drop, ...rest } = s;
  return rest as Script;
}

async function rpcRunScript(
  name: string,
  waitForResult: boolean,
  userParams: Record<string, string>
): Promise<RunResult | { started: true }> {
  if (!name) throw new Error('参数 name 必填');
  const all = await listScripts();
  const target = all.find((s) => s.name === name);
  if (!target) throw new Error(`脚本不存在：${name}`);

  if (!waitForResult) {
    runScript(target, userParams).catch((e) => console.error('[webxport mcp] background run failed:', e));
    return { started: true };
  }

  const result = await runScript(target, userParams);
  return result;
}

function normalizeUserParams(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out;
}

async function rpcGetRuns(name: string | undefined): Promise<unknown> {
  if (name) {
    const s = (await listScripts()).find((s) => s.name === name);
    if (!s) throw new Error(`脚本不存在：${name}`);
    return { runs: s.runs };
  }
  const all = await listScripts();
  return all.map((s) => ({ name: s.name, runs: s.runs }));
}

function rpcGetRunStatus(): unknown {
  return getRunState();
}

async function rpcSetSchedule(
  name: string,
  timeOfDay: string | null | undefined
): Promise<{
  name: string;
  schedule: string | null;
  timezone: string;
  nextRunAt: string | null;
}> {
  if (!name?.trim()) throw new Error('参数 name 必填');

  const normalized = normalizeTimeOfDay(timeOfDay);

  const all = await listScripts();
  const target = all.find((s) => s.name === name);
  if (!target) throw new Error(`脚本不存在：${name}`);

  await patchScript(target.id, { schedule: { timeOfDay: normalized ?? '' } });
  if (normalized) await scheduleScript(target.id, normalized);
  else await unscheduleScript(target.id);

  // 返回时区 + 下次执行 UTC 时间戳，让 AI 能够立刻确认理解一致——
  // 不然 AI 传 "07:30" 时只能猜服务端是按它的本地时还是 UTC 解释
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const nextRunAt = normalized ? computeNextRunUtc(normalized) : null;

  console.log(
    '[webxport mcp] schedule changed via AI:',
    target.name,
    '→',
    normalized ?? '(cleared)',
    'tz=' + timezone,
    'nextRun=' + (nextRunAt ?? 'none')
  );
  return { name: target.name, schedule: normalized, timezone, nextRunAt };
}

/** Mirror of scheduler.ts logic: next occurrence of HH:mm in local time, as
 *  a UTC ISO-8601 string. AI uses this to validate it understood the timezone
 *  intent correctly. */
function computeNextRunUtc(timeOfDay: string): string {
  const [hh, mm] = timeOfDay.split(':').map(Number);
  const next = new Date();
  next.setHours(hh, mm, 0, 0);
  if (next.getTime() <= Date.now()) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

function rpcGetRecentLogs(
  limit: number | undefined,
  levels: LogEntry['level'][] | undefined
): { entries: { level: string; ts: string; message: string }[] } {
  const raw = getRecentLogs(limit, levels);
  return {
    entries: raw.map(e => ({
      level: e.level,
      ts: new Date(e.ts).toISOString(),
      message: e.message,
    })),
  };
}

async function rpcUpdateScriptParams(
  name: string,
  overrides: Record<string, string>
): Promise<{ name: string; params: { name: string; default: string }[] }> {
  if (!name?.trim()) throw new Error('参数 name 必填');
  const overrideKeys = Object.keys(overrides);
  if (overrideKeys.length === 0) throw new Error('params 不能为空');

  const all = await listScripts();
  const target = all.find((s) => s.name === name);
  if (!target) throw new Error(`脚本不存在：${name}`);

  const current = target.apiParams ?? [];
  const unknown = overrideKeys.filter((k) => !current.some((p) => p.name === k));
  if (unknown.length > 0) {
    throw new Error(`未知参数：${unknown.join(', ')}。当前参数：${current.map((p) => p.name).join(', ')}`);
  }

  const next = current.map((p) =>
    overrides[p.name] !== undefined ? { ...p, default: overrides[p.name].trim() } : p
  );
  await patchScript(target.id, { apiParams: next });

  console.log('[webxport mcp] params updated via AI:', target.name, overrides);
  return {
    name: target.name,
    params: next.map((p) => ({ name: p.name, default: p.default })),
  };
}

function normalizeTimeOfDay(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw new Error('timeOfDay 必须是 "HH:mm" 字符串或 null');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!m) throw new Error(`timeOfDay 格式应为 "HH:mm"（24 小时制），收到：${raw}`);
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    throw new Error(`timeOfDay 超出范围：${raw}`);
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
