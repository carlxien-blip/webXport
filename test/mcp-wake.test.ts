// 「唤醒连接」扩展侧修复的结构锁（2026-08-10 调查后的两刀之二；server 侧那刀在
// mcp-server/test/connect-wait.test.js 用行为测试锁）。
// mcp-bridge.ts 是 background 模块，node 里跑不动，照 frozen-url.test.ts 先例扫源码。
//
// 两个洞（调查实证）：
//   ① ws close 只删 pool 不触发重扫——旧会话关掉、新会话 server 绑回同一个端口，
//      扩展要干等 1 分钟 alarm 才重连。
//   ② 电脑睡醒后的半开 socket（readyState 还是 OPEN）要 50s 心跳超时才判死，
//      期间 popup 显示「已连接」与现实相反、端口被僵尸占着。

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '..', 'src');
const strip = (s: string) => s.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const bridge = strip(readFileSync(join(SRC, 'background', 'mcp-bridge.ts'), 'utf8'));

describe('mcp-bridge：close 后主动重扫（洞①）', () => {
  const closeBlock = bridge.slice(
    bridge.indexOf("ws.addEventListener('close'"),
    bridge.indexOf("ws.addEventListener('error'")
  );

  it('confirmed 连接断开后触发 lastScanAt=0 + scanOnce（不再干等 1 分钟 alarm）', () => {
    expect(closeBlock).toContain('lastScanAt = 0');
    expect(closeBlock).toContain('scanOnce()');
  });

  it('重扫是延时单次（给新 server 起监听的时间），不是同步循环', () => {
    expect(closeBlock).toMatch(/setTimeout\(/);
  });
});

describe('端口池两侧对齐（方案 D：6→12，2026-08-10）', () => {
  it('扩展扫描 = 7654-7665 共 12 口', () => {
    const m = bridge.match(/const PORT_RANGE = \[([\d,\s]+)\]/);
    expect(m).toBeTruthy();
    const ports = m![1].split(',').map((s) => Number(s.trim()));
    expect(ports).toEqual([7654, 7655, 7656, 7657, 7658, 7659, 7660, 7661, 7662, 7663, 7664, 7665]);
  });

  it('server 绑定范围与扩展一致（两侧漂移 = 新口上的 server 扩展看不见）', () => {
    const srv = readFileSync(join(__dirname, '..', 'mcp-server', 'src', 'ws-bridge.ts'), 'utf8');
    expect(srv).toMatch(/PORT_RANGE_START = 7654/);
    expect(srv).toMatch(/PORT_RANGE_END = 7665/);
  });
});

describe('mcp-server idle 释放（方案 A）与扩展侧修复不打架', () => {
  const srv = strip(readFileSync(join(__dirname, '..', 'mcp-server', 'src', 'ws-bridge.ts'), 'utf8'));

  it('释放端口时把扩展连接一并掐掉（否则扩展连接池占着端口位，新 server 连不进来）', () => {
    const rel = srv.slice(srv.indexOf('private releasePort'), srv.indexOf('private async ensureBound'));
    expect(rel).toContain('ws.terminate()');
    expect(rel).toContain('this.extensions.clear()');
    expect(rel).toContain('this.wss.close()');
  });

  it('零误杀：idle 只看 tool call 时间戳，三个调用入口都 touch + ensureBound', () => {
    const touches = srv.match(/this\.lastActivityAt = Date\.now\(\);\s*await this\.ensureBound\(\)/g) ?? [];
    expect(touches.length).toBe(3);
  });

  it('idle timer unref（不拦 stdin 自杀 / 测试进程退出）', () => {
    expect(srv).toMatch(/this\.idleTimer\.unref\?\.\(\)/);
  });
});

describe('mcp-bridge：popup 打开时探活（洞②）', () => {
  const probe = bridge.slice(bridge.indexOf('function probeStaleConnections'));

  it('getMcpState 每次都探（popup warm 轮询 5s 一次 = 用户看着 popup 时秒级判死）', () => {
    expect(bridge).toMatch(/prunePool\(\);\s*probeStaleConnections\(\);/);
  });

  it('只对回过 pong 的 server 启用（老版 server 不回 pong，不误杀）', () => {
    expect(probe).toContain('pongSupported');
  });

  it('判死条件 = 探测后没有新 pong；回了 pong 的健康连接不动', () => {
    expect(probe).toMatch(/cur\.lastPongAt > before/);
  });

  it('判死后断开 + 立即重扫', () => {
    expect(probe).toContain('cur.ws.close()');
    expect(probe).toContain('lastScanAt = 0');
    expect(probe).toContain('scanOnce()');
  });
});

describe('定价文案清扫（¥49.9 早鸟是历史档，不再对新用户出现）', () => {
  it.each([
    ['src/popup/App.tsx'],
    ['src/background/license.ts'],
    ['src/background/mcp-bridge.ts'],
    ['src/shared/api-base.ts'],
  ])('%s 不再含 49.9', (rel) => {
    const src = readFileSync(join(__dirname, '..', ...rel.split('/')), 'utf8');
    expect(src).not.toContain('49.9');
  });

  it('现行两档口径在锁屏墙上（¥29.9/月 + ¥199 买断）', () => {
    const app = readFileSync(join(SRC, 'popup', 'App.tsx'), 'utf8');
    expect(app).toContain('¥29.9/月');
    expect(app).toContain('¥199');
  });
});

describe('引导第 2 步：AI 替用户装（2026-08-10 Carl 拍的新主路径）', () => {
  const app = readFileSync(join(SRC, 'popup', 'App.tsx'), 'utf8');

  it('主路径 = 复制发给 AI 的提示词，指向 ai-install 页', () => {
    expect(app).toContain('https://webxport.kaerai.club/ai-install');
    expect(app).toContain('AI_INSTALL_PROMPT');
  });

  it('复制后落 storage（popup 重开等待态不丢）+ 有等待检测文案', () => {
    expect(app).toContain('webxport.onboarding.aiCopiedAt');
    expect(app).toContain('正在等 AI 装好并连上');
  });

  it('超 60 秒出排查提示（claude mcp list + 重启客户端 + 安装指南链接）', () => {
    expect(app).toMatch(/aiCopiedAt > 60_000/);
    expect(app).toContain('claude mcp list');
  });

  it('手动安装保留在折叠区，且明说要重启 AI 客户端才生效', () => {
    expect(app).toContain('手动安装（自己贴命令）');
    expect(app).toContain('claude mcp add -s user webxport npx -y @webxport/mcp');
    expect(app).toMatch(/重启 AI 客户端/);
  });
});
