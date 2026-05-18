// 环形缓冲区记录 service worker 控制台输出，让 MCP `get_recent_logs` 工具能
// 直接喂给 AI 调试——省掉"请打开 chrome://extensions/ 找日志粘给我"这一步。
//
// 只拦 console.log/warn/error；info/debug 跳过以减少噪声。

export interface LogEntry {
  level: 'log' | 'warn' | 'error';
  ts: number;
  message: string;
}

const BUFFER_SIZE = 500;
const buffer: LogEntry[] = [];
let installed = false;

export function installLogBuffer(): void {
  if (installed) return;
  installed = true;

  const orig = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };

  function capture(level: LogEntry['level'], args: unknown[]): void {
    let message: string;
    try {
      message = args.map(a => {
        if (typeof a === 'string') return a;
        if (a instanceof Error) return a.message;
        try { return JSON.stringify(a); } catch { return String(a); }
      }).join(' ');
    } catch {
      message = '[log-buffer: failed to serialize]';
    }
    if (message.length > 2000) message = message.slice(0, 2000) + ' …[truncated]';
    buffer.push({ level, ts: Date.now(), message });
    if (buffer.length > BUFFER_SIZE) buffer.shift();
  }

  console.log = (...args: unknown[]) => { capture('log', args); orig.log(...args); };
  console.warn = (...args: unknown[]) => { capture('warn', args); orig.warn(...args); };
  console.error = (...args: unknown[]) => { capture('error', args); orig.error(...args); };
}

export function getRecentLogs(limit?: number, levelFilter?: LogEntry['level'][]): LogEntry[] {
  let entries = buffer;
  if (levelFilter && levelFilter.length > 0) {
    entries = entries.filter(e => levelFilter.includes(e.level));
  }
  const n = limit && limit > 0 ? Math.min(limit, entries.length) : entries.length;
  return entries.slice(-n);
}
