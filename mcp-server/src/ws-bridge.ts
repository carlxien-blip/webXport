import { WebSocketServer, WebSocket } from 'ws';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PORT_RANGE_START = 7654;
const PORT_RANGE_END = 7659;
const HOST = '127.0.0.1';

/** 零连接时先等这么久再报错（每 500ms 看一眼连接表）。新会话的 server 刚起来时，
 *  扩展要靠自己的扫描才连上来（popup 开着 ≤5s、关着最长 1 分钟 alarm）——立刻抛错
 *  就是用户看到的「明明唤醒了还说没连接」（2026-08-10 调查复现）。
 *  WEBXPORT_CONNECT_WAIT_MS 供测试缩短，用户环境不用设。 */
const CONNECT_WAIT_MS = Number(process.env.WEBXPORT_CONNECT_WAIT_MS ?? 10_000);
const CONNECT_WAIT_TEXT = `等了 ${Math.round(CONNECT_WAIT_MS / 1000)} 秒`;

/** 从 package.json 读版本——避免在代码里 hardcode 然后忘了 bump。 */
const SERVER_VERSION: string = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    // dist/ws-bridge.js → ../package.json
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (e: Error) => void;
  timeout: NodeJS.Timeout;
}

interface RpcReply {
  type: 'rpc-reply';
  id: number;
  result?: unknown;
  error?: string;
}

/** 一个扩展连接（一个 Chrome / 一份 storage 的 SW）。 */
interface ExtensionConn {
  ws: WebSocket;
  /** 每个 Chrome / storage 唯一（= 扩展 deviceId）。连接表的 key，路由用。 */
  connectionId: string;
  /** 用户起的店名；没起名时为空串。只做隔离过滤用，可能多个连接都为空。 */
  profileId: string;
  profileLabel: string;
  version: string;
  /** 每条连接独立的 RPC pending 表——id 是本连接私有。 */
  pending: Map<number, PendingCall>;
  nextId: number;
}

export interface ConnectionInfo {
  connectionId: string;
  profileId: string;
  profileLabel: string;
  /** 扩展报上来的版本号（client-hello 自 v0.3.1 起就带）；没报出来是 '?'。
   *  version-notice 用它判断对面是不是旧扩展。 */
  version: string;
}

export type CallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

class WSBridge {
  private wss: WebSocketServer | null = null;
  private port: number = -1;
  /** connectionId → connection。同一个 Chrome 重连会替换旧连接（避免内存泄漏），
   *  但不同 Chrome 的连接全部共存——connectionId 唯一，未命名也不会撞 key。 */
  private extensions: Map<string, ExtensionConn> = new Map();

  async init(): Promise<void> {
    const envPort = process.env.WEBXPORT_MCP_PORT;
    if (envPort) {
      const port = Number(envPort);
      this.wss = await this.bindPort(port);
      this.port = port;
    } else {
      for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port++) {
        try {
          this.wss = await this.bindPort(port);
          this.port = port;
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
        }
      }
    }
    if (!this.wss) {
      throw new Error(
        `[webxport-mcp] no free port available in ${PORT_RANGE_START}-${PORT_RANGE_END}; if you have many Claude Code sessions, restart some.`
      );
    }
    process.stderr.write(`[webxport-mcp] WS bridge listening on ${HOST}:${this.port}\n`);
    this.wss.on('connection', (ws) => this.onConnection(ws));
    this.wss.on('error', (e) => console.error('[webxport-mcp] WSS error:', e));
  }

  private bindPort(port: number): Promise<WebSocketServer> {
    return new Promise((resolve, reject) => {
      const server = new WebSocketServer({ host: HOST, port });
      const onListening = () => {
        server.off('error', onError);
        resolve(server);
      };
      const onError = (e: Error) => {
        server.off('listening', onListening);
        reject(e);
      };
      server.once('listening', onListening);
      server.once('error', onError);
    });
  }

  private onConnection(ws: WebSocket): void {
    process.stderr.write(`[webxport-mcp] extension connecting on port ${this.port}\n`);
    // 发 server-hello 后等扩展发 client-hello 才注册——hello 没收到的连接就一直
    // 待在 limbo（直到关闭超时），不影响其他 Profile。
    ws.send(
      JSON.stringify({ type: 'webxport-server-hello', port: this.port, version: SERVER_VERSION })
    );

    let registered: ExtensionConn | null = null;

    ws.on('message', (data) => {
      const text = data.toString();
      if (!registered) {
        // 期待 client-hello
        try {
          const msg = JSON.parse(text);
          if (msg && msg.type === 'webxport-client-hello' && typeof msg.profileId === 'string') {
            // connectionId 是连接表 key（每个 Chrome 唯一）。老版本扩展不发
            // connectionId，回退用 profileId 兼容。
            const connectionId: string =
              (typeof msg.connectionId === 'string' && msg.connectionId) || msg.profileId || 'unknown';
            // 替换同 connectionId 的旧连接（同一个 Chrome 的 SW 重启会重连）
            const old = this.extensions.get(connectionId);
            if (old && old.ws.readyState === WebSocket.OPEN) {
              old.ws.close(1000, 'replaced by new connection from same chrome');
            }
            registered = {
              ws,
              connectionId,
              profileId: msg.profileId,
              profileLabel: msg.profileLabel || msg.profileId || '(未命名)',
              version: msg.version || '?',
              pending: new Map(),
              nextId: 1,
            };
            this.extensions.set(connectionId, registered);
            process.stderr.write(
              `[webxport-mcp] registered conn=${connectionId.slice(0, 6)} profile=${registered.profileLabel} v${registered.version}; total connections=${this.extensions.size}\n`
            );
            return;
          }
        } catch {}
        // 不是合法 hello——拒绝
        return;
      }
      // 已注册：当作 RPC reply 处理
      this.onMessage(registered, text);
    });

    ws.on('close', () => {
      if (registered) {
        // 只在 this.extensions 中仍是这个连接时才删（防替换时误删新的）
        const current = this.extensions.get(registered.connectionId);
        if (current === registered) this.extensions.delete(registered.connectionId);
        process.stderr.write(
          `[webxport-mcp] disconnected profile=${registered.profileLabel}; remaining=${this.extensions.size}\n`
        );
        for (const [id, p] of registered.pending) {
          clearTimeout(p.timeout);
          p.reject(new Error('extension disconnected mid-call'));
          registered.pending.delete(id);
        }
      }
    });
    ws.on('error', (e) => process.stderr.write(`[webxport-mcp] ws error: ${e.message}\n`));
  }

  private onMessage(conn: ExtensionConn, text: string): void {
    let msg: RpcReply;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    // 扩展心跳 ping → 回 pong，让扩展能判断连接是否假死（半开 socket 不会
    // 触发 close 事件，扩展靠收不到 pong 才能察觉并重连）。
    if ((msg as { type?: string }).type === 'ping') {
      if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    if (msg.type !== 'rpc-reply') return;
    const call = conn.pending.get(msg.id);
    if (!call) return;
    conn.pending.delete(msg.id);
    clearTimeout(call.timeout);
    if (msg.error !== undefined) call.reject(new Error(msg.error));
    else call.resolve(msg.result);
  }

  /** 列出所有已注册的连接（每个 Chrome 一条），含 profile 名供过滤 / 贴标签。 */
  listConnections(): ConnectionInfo[] {
    return Array.from(this.extensions.values()).map((c) => ({
      connectionId: c.connectionId,
      profileId: c.profileId,
      profileLabel: c.profileLabel,
      version: c.version,
    }));
  }

  /** 条件不满足就每 500ms 重看一眼，最多等 CONNECT_WAIT_MS。等到 = true。 */
  private async waitFor(ready: () => boolean): Promise<boolean> {
    if (ready()) return true;
    const deadline = Date.now() + CONNECT_WAIT_MS;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      if (ready()) return true;
    }
    return ready();
  }

  private openConn(connectionId: string): ExtensionConn | undefined {
    const c = this.extensions.get(connectionId);
    return c && c.ws.readyState === WebSocket.OPEN ? c : undefined;
  }

  /** 向指定连接发 RPC。连接还没来先等一小会儿（见 CONNECT_WAIT_MS）。 */
  async callOne(connectionId: string, method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    if (!(await this.waitFor(() => this.openConn(connectionId) !== undefined))) {
      throw new Error(
        `${CONNECT_WAIT_TEXT}，对应的 Chrome 还没连上 MCP server。打开那个 Chrome 的 webXport 弹窗一次（浏览器右上角 W 图标），然后重试。`
      );
    }
    return this.send(this.openConn(connectionId)!, method, params, timeoutMs);
  }

  /** 向所有连接并发发 RPC，返回 Map<connectionId, result | error>。
   *  list_scripts 这种「聚合所有 Chrome 的脚本」用。某条连接失败不阻塞其他。
   *  零连接先等一小会儿（见 CONNECT_WAIT_MS）——新会话首调 / 唤醒后立刻重试都靠它接住。 */
  async callAll(
    method: string,
    params: unknown,
    timeoutMs = 30_000
  ): Promise<Map<string, CallOutcome>> {
    await this.waitFor(() => this.isConnected());
    const conns = Array.from(this.extensions.values()).filter(
      (c) => c.ws.readyState === WebSocket.OPEN
    );
    if (conns.length === 0) {
      throw new Error(
        `${CONNECT_WAIT_TEXT}，没有任何 Chrome 的 webXport 扩展连上 MCP server。打开 Chrome 里 webXport 插件的弹窗一次（W 图标），然后重试。`
      );
    }
    const results: [string, CallOutcome][] = await Promise.all(
      conns.map(async (c): Promise<[string, CallOutcome]> => {
        try {
          const r = await this.send(c, method, params, timeoutMs);
          return [c.connectionId, { ok: true, result: r }];
        } catch (e) {
          return [c.connectionId, { ok: false, error: (e as Error).message }];
        }
      })
    );
    return new Map(results);
  }

  /** Legacy 调用方式：随便挑一个连接调。新代码尽量用 callOne / callAll。 */
  async call(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    await this.waitFor(() => this.isConnected());
    const conn = Array.from(this.extensions.values()).find((c) => c.ws.readyState === WebSocket.OPEN);
    if (!conn) {
      throw new Error(
        `${CONNECT_WAIT_TEXT}，扩展还没连上 MCP server。打开 Chrome 里 webXport 插件的弹窗一次（W 图标），然后重试。`
      );
    }
    return this.send(conn, method, params, timeoutMs);
  }

  private send(conn: ExtensionConn, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const id = conn.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        conn.pending.delete(id);
        reject(new Error(`RPC timeout: ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      conn.pending.set(id, { resolve, reject, timeout });
      conn.ws.send(JSON.stringify({ type: 'rpc', id, method, params }));
    });
  }

  isConnected(): boolean {
    return Array.from(this.extensions.values()).some((c) => c.ws.readyState === WebSocket.OPEN);
  }

  /** 测试收尾用：关掉监听、掐掉连接，让 node --test 进程能退出。生产不调。 */
  closeForTest(): void {
    for (const c of this.extensions.values()) c.ws.terminate();
    this.extensions.clear();
    this.wss?.close();
  }

  getPort(): number {
    return this.port;
  }
}

export const bridge = new WSBridge();
