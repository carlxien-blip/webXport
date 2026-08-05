// 串行运行队列的行为锁。
//
// 背景（2026-08 生产实证）：runner 原来只有一个全局 `isRunning` 布尔锁，撞上就
// `throw '已有任务在运行'`，scheduler 的 catch 又把它当普通失败吞掉。chrome.alarms
// 在 SW 唤醒后会把同刻到期的 alarm 一起放出来 —— 一个用户把 4 个脚本设在同一分钟
// （00:25–00:33），于是每天有 3 个任务静默消失，数据缺失还没人知道。
//
// 这里锁死队列的四条真正要命的性质：
//   ① 撞车的都会跑，一个不丢，而且是串行、按到达顺序；
//   ② 某次 run 抛错/卡住，队列能恢复，后面的照跑，不永久堵死；
//   ③ 队列满 → 明确抛错（让调用方写进运行历史），且不影响已排上的；
//   ④ 等待超时 → 该等待者放弃并让位，不把后面一串一起堵死。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RunQueue, MAX_QUEUED_RUNS, QUEUE_WAIT_TIMEOUT_MS } from '../src/background/run-queue';

/** 把挂起的 microtask 全跑完（acquire 里有好几层 then，数 tick 太脆）。 */
const flush = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

/** 手动可控的 "run"：拿到闸后一直不结束，直到测试调 resolve()。 */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

/** 模拟一次经过队列的 run：acquire → 干活 → finally release（调用方合约）。 */
async function runThrough(
  q: RunQueue,
  log: string[],
  name: string,
  body: () => Promise<void>,
): Promise<void> {
  const release = await q.acquire();
  log.push(`${name}:start`);
  try {
    await body();
    log.push(`${name}:end`);
  } catch (e) {
    log.push(`${name}:threw`);
    throw e;
  } finally {
    release();
  }
}

describe('RunQueue：同刻撞车不丢任务', () => {
  it('A 在跑时 B、C 同时触发 → 三个最终都执行，串行且按到达顺序', async () => {
    const q = new RunQueue();
    const log: string[] = [];
    const a = deferred();
    const b = deferred();
    const c = deferred();

    // A 先拿到闸并卡在里面
    const pa = runThrough(q, log, 'A', () => a.promise);
    await flush();
    expect(log).toEqual(['A:start']);

    // B、C 同刻触发（alarm 一起放出来那一幕）
    const pb = runThrough(q, log, 'B', () => b.promise);
    const pc = runThrough(q, log, 'C', () => c.promise);
    await flush();

    // 关键断言 1：B、C 没有被拒绝、也没有插队开跑——它们在等
    expect(log).toEqual(['A:start']);
    expect(q.waiting).toBe(2);

    // A 结束 → B 自动接上
    a.resolve();
    await pa;
    await flush();
    expect(log).toEqual(['A:start', 'A:end', 'B:start']);
    expect(q.waiting).toBe(1);

    // B 结束 → C 自动接上
    b.resolve();
    await pb;
    await flush();
    expect(log).toEqual(['A:start', 'A:end', 'B:start', 'B:end', 'C:start']);

    c.resolve();
    await pc;

    // 关键断言 2：三个全跑完，串行、顺序 = 到达顺序，一个没丢
    expect(log).toEqual([
      'A:start', 'A:end',
      'B:start', 'B:end',
      'C:start', 'C:end',
    ]);
    expect(q.waiting).toBe(0);
  });

  it('前一个 run 抛错 → 队列不断链，后面的照跑', async () => {
    const q = new RunQueue();
    const log: string[] = [];

    const pa = runThrough(q, log, 'A', async () => { throw new Error('boom'); });
    const paAssert = expect(pa).rejects.toThrow('boom');
    const pb = runThrough(q, log, 'B', async () => { /* 正常 */ });

    await paAssert;
    await pb;

    expect(log).toEqual(['A:start', 'A:threw', 'B:start', 'B:end']);
    expect(q.waiting).toBe(0);
  });

  it('run 卡死超过等待上限 → 等待者放弃并让位，不把整条队列永久堵死', async () => {
    vi.useFakeTimers();
    try {
      // 等待上限 2 分钟（真值 20 分钟，快进即可）
      const q = new RunQueue(MAX_QUEUED_RUNS, 2 * 60_000);
      const log: string[] = [];
      const stuck = deferred();

      const pa = runThrough(q, log, 'A', () => stuck.promise); // 永不结束
      await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(['A:start']);

      const pb = runThrough(q, log, 'B', async () => { /* 永远轮不到 */ });
      // 断言先挂上再快进——否则 reject 发生时还没有 handler
      const pbAssert = expect(pb).rejects.toThrow(/排队等待超过 2 分钟/);
      await vi.advanceTimersByTimeAsync(0);
      expect(q.waiting).toBe(1);

      await vi.advanceTimersByTimeAsync(2 * 60_000 + 100);
      await pbAssert;
      // 让位了：等待计数归零，超时者没继续占着队列
      expect(q.waiting).toBe(0);
      expect(log).toEqual(['A:start']); // B 从没开跑

      // 卡死的 A 最终结束后，队列仍可用（不是一次超时就永久报废）
      stuck.resolve();
      await pa;
      const log2: string[] = [];
      const pd = runThrough(q, log2, 'D', async () => {});
      await vi.advanceTimersByTimeAsync(0);
      await pd;
      expect(log2).toEqual(['D:start', 'D:end']);
      expect(q.waiting).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('队列满 → 明确抛错（调用方据此写进运行历史），已排上的不受影响', async () => {
    const q = new RunQueue(2, QUEUE_WAIT_TIMEOUT_MS); // 上限 2 个等待者
    const log: string[] = [];
    const a = deferred();

    const pa = runThrough(q, log, 'A', () => a.promise);
    await flush();

    const pb = runThrough(q, log, 'B', async () => {});
    const pc = runThrough(q, log, 'C', async () => {});
    await flush();
    expect(q.waiting).toBe(2);

    // 第 3 个等待者：超限，明确抛错，绝不静默丢
    await expect(q.acquire()).rejects.toThrow('前面已经排了 2 个任务（上限 2）');

    // 已排上的 B、C 一个不少地跑完
    a.resolve();
    await Promise.all([pa, pb, pc]);
    expect(log).toEqual([
      'A:start', 'A:end',
      'B:start', 'B:end',
      'C:start', 'C:end',
    ]);
    expect(q.waiting).toBe(0);
  });

  it('waiting 只数等待者、不含正在跑的那个（注释与行为一致）', async () => {
    const q = new RunQueue();
    const a = deferred();
    expect(q.waiting).toBe(0);

    const pa = runThrough(q, [], 'A', () => a.promise);
    await flush();
    // A 正在跑 —— 它不算「等待者」
    expect(q.waiting).toBe(0);

    const pb = runThrough(q, [], 'B', async () => {});
    await flush();
    expect(q.waiting).toBe(1);

    a.resolve();
    await Promise.all([pa, pb]);
    expect(q.waiting).toBe(0);
  });

  it('release 幂等：重复调用不会把后面的人多放一个进来', async () => {
    const q = new RunQueue();
    const release = await q.acquire();
    release();
    release();
    release();
    // 队列仍然健康、可继续用
    const log: string[] = [];
    await runThrough(q, log, 'B', async () => {});
    expect(log).toEqual(['B:start', 'B:end']);
    expect(q.waiting).toBe(0);
  });
});

describe('RunQueue 默认参数', () => {
  it('上限和等待超时是明确的常量（改动要有意识）', () => {
    expect(MAX_QUEUED_RUNS).toBe(5);
    expect(QUEUE_WAIT_TIMEOUT_MS).toBe(20 * 60_000);
  });
});

// ── 接线守门 ───────────────────────────────────────────────────────────
// 上一版本这个队列写好了却**没接进 runner**，等于白写。runner.ts 在 node 里 import
// 不动（platform-report 模块级就调 chrome.runtime.getManifest()），要跑真集成得整套
// chrome 假实现——为一处改动建那层不值。所以照本仓库既有做法（见
// no-cross-context-imports.test.ts / url-extractor-drift.test.ts）扫源码锁接线。
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const runnerSrc = readFileSync(join(SRC, 'background', 'runner.ts'), 'utf8');
const schedulerSrc = readFileSync(join(SRC, 'background', 'scheduler.ts'), 'utf8');
const messagesSrc = readFileSync(join(SRC, 'shared', 'messages.ts'), 'utf8');

describe('接线：RunQueue 真的接进了 runner / scheduler', () => {
  it('runner 从 run-queue import 并 acquire()', () => {
    expect(runnerSrc).toMatch(/import\s*\{[^}]*\bRunQueue\b[^}]*\}\s*from\s*['"]\.\/run-queue['"]/);
    expect(runnerSrc).toMatch(/runQueue\.acquire\(\)/);
  });

  it('runner 里那个会丢任务的裸布尔锁已经没了', () => {
    // 这两条中任意一条复活 = 撞车又开始静默丢任务
    expect(runnerSrc).not.toContain('已有任务在运行');
    expect(runnerSrc).not.toMatch(/^\s*let isRunning\b/m);
  });

  it('release() 在 finally 里调（否则后面排队的永远排不上）', () => {
    // 只锁「release 在 finally 块里」这一条真性质。原来写死了 `finally { release(); }`
    // 一个语句，2026-08-04e 往同一个 finally 里加了 `starting = null`（摘掉
    // 「正在打开页面」占位）就把它误伤了 —— 放宽成允许同块里有别的收尾语句。
    expect(runnerSrc).toMatch(/finally\s*\{[^}]*\brelease\(\);/);
  });

  it('acquire 抛错（队列满/等待超时）被写进运行历史，不是 console 了事', () => {
    // acquire 的 catch 块里必须落 recordRunResult
    const catchBlock = runnerSrc.slice(
      runnerSrc.indexOf('release = await runQueue.acquire();'),
      runnerSrc.indexOf('return await runScriptWithoutQueue'),
    );
    expect(catchBlock).toContain('recordRunResult');
    expect(catchBlock).toContain('reportFailedRun');
  });

  it('scheduler 不再把撞锁当普通失败静默吞掉', () => {
    // 旧形态：catch 里只有一句 console.error，结果连"哪个脚本没跑"都看不出来
    expect(schedulerSrc).not.toMatch(/catch\s*\(e\)\s*\{\s*console\.error\('\[webxport\] scheduled run failed:', e\);\s*\}/);
    // 新形态：非 success 的定时结果要留声
    expect(schedulerSrc).toMatch(/result\.status !== 'success'/);
  });

  it('RunState 带上排队数，popup 能显示「后面还有几个」', () => {
    expect(messagesSrc).toMatch(/queued:\s*number/);
  });
});
