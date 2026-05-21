import { WebSocketServer, WebSocket } from 'ws';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PORT_RANGE_START = 7654;
const PORT_RANGE_END = 7659;
const HOST = '127.0.0.1';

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

/** 一个扩展连接（一个 Chrome Profile 的 SW）。 */
interface ExtensionConn {
  ws: WebSocket;
  profileId: string;
  profileLabel: string;
  version: string;
  /** 每条连接独立的 RPC pending 表——id 是本连接私有。 */
  pending: Map<number, PendingCall>;
  nextId: number;
}

export interface ProfileInfo {
  profileId: string;
  profileLabel: string;
}

export type CallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

class WSBridge {
  private wss: WebSocketServer | null = null;
  private port: number = -1;
  /** profileId → connection。同一个 Profile 重连会替换旧连接（避免内存泄漏），
   *  但不同 Profile 的连接全部共存。 */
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
            // 替换同 profileId 的旧连接（同一个 Profile 的 SW 重启会重连）
            const old = this.extensions.get(msg.profileId);
            if (old && old.ws.readyState === WebSocket.OPEN) {
              old.ws.close(1000, 'replaced by new connection from same profile');
            }
            registered = {
              ws,
              profileId: msg.profileId,
              profileLabel: msg.profileLabel || msg.profileId,
              version: msg.version || '?',
              pending: new Map(),
              nextId: 1,
            };
            this.extensions.set(msg.profileId, registered);
            process.stderr.write(
              `[webxport-mcp] registered profile=${registered.profileLabel} (${registered.profileId.slice(0, 6)}) v${registered.version}; total connections=${this.extensions.size}\n`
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
        const current = this.extensions.get(registered.profileId);
        if (current === registered) this.extensions.delete(registered.profileId);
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
    if (msg.type !== 'rpc-reply') return;
    const call = conn.pending.get(msg.id);
    if (!call) return;
    conn.pending.delete(msg.id);
    clearTimeout(call.timeout);
    if (msg.error !== undefined) call.reject(new Error(msg.error));
    else call.resolve(msg.result);
  }

  /** 列出所有已注册的 Profile（用于 list_scripts 聚合时给每条脚本贴 owner 标签）。 */
  listProfiles(): ProfileInfo[] {
    return Array.from(this.extensions.values()).map((c) => ({
      profileId: c.profileId,
      profileLabel: c.profileLabel,
    }));
  }

  /** 向指定 Profile 发 RPC。 */
  async callOne(profileId: string, method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const conn = this.extensions.get(profileId);
    if (!conn || conn.ws.readyState !== WebSocket.OPEN) {
      throw new Error(
        `Profile "${profileId.slice(0, 6)}" 没连上 MCP server。打开对应 Chrome Profile 的 webXport popup 一次（W 图标）唤醒它。`
      );
    }
    return this.send(conn, method, params, timeoutMs);
  }

  /** 向所有 Profile 并发发 RPC，返回 Map<profileId, result | error>。
   *  list_scripts 这种「聚合所有 Profile 的脚本」用。某个 Profile 失败不阻塞其他。 */
  async callAll(
    method: string,
    params: unknown,
    timeoutMs = 30_000
  ): Promise<Map<string, CallOutcome>> {
    const conns = Array.from(this.extensions.values()).filter(
      (c) => c.ws.readyState === WebSocket.OPEN
    );
    if (conns.length === 0) {
      throw new Error(
        '没有任何 Chrome Profile 的扩展连上 MCP server。打开 webXport popup 一次唤醒。'
      );
    }
    const results: [string, CallOutcome][] = await Promise.all(
      conns.map(async (c): Promise<[string, CallOutcome]> => {
        try {
          const r = await this.send(c, method, params, timeoutMs);
          return [c.profileId, { ok: true, result: r }];
        } catch (e) {
          return [c.profileId, { ok: false, error: (e as Error).message }];
        }
      })
    );
    return new Map(results);
  }

  /** Legacy 调用方式：随便挑一个连接调。新代码尽量用 callOne / callAll。 */
  async call(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const conn = Array.from(this.extensions.values()).find((c) => c.ws.readyState === WebSocket.OPEN);
    if (!conn) {
      throw new Error(
        '扩展未连接到 MCP server。请打开 Chrome 中 webXport 插件的 popup 一次以唤醒它（W 图标），然后重试。'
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

  getPort(): number {
    return this.port;
  }
}

export const bridge = new WSBridge();
