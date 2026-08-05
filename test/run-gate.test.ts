// 并发队列修复的**用户可见面**的两个补丁（2026-08-04d 真浏览器验收发现，08-04e 修）。
//
// ① 撞的是「这个脚本自己」时不弹 confirm、静默再排一次 —— 用户看不见反馈会接着点，
//    最后排出一串重复导出，比旧的可见报错更糟；而"看着没反应就再点一下"正是整个
//    队列修复要治的病根，不能用同一种伤害去治它。
// ② `getRunState()` 有段隐身窗口：`acquire()` 之后、`active` 建起来之前
//    （openOrFocusTab + waitForTabComplete，慢站最长 30s）报 running:false ——
//    横幅消失、排队数一起被藏，而且这窗口里点运行连 confirm 都不弹。
//
// 这里锁死的性质：
//   A. 不忙 → 直接跑，不打扰；
//   B. 忙的是别的脚本 → 排队话术（原样保留，上一轮真浏览器验过的文案不要漂）；
//   C. 忙的是它自己 → 换一套劝退话术，且必须明说"会多出一份重复的文件"；
//   D. phase='starting'（tab 还在开）同样算忙 —— 这就是②那个窗口不再漏判的证据。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideRunClick } from '../src/shared/run-gate';
import type { RunState } from '../src/shared/messages';

const running = (over: Partial<Extract<RunState, { running: true }>> = {}): RunState => ({
  running: true,
  scriptId: 'script-A',
  scriptName: '千帆笔记',
  doneSteps: 1,
  totalSteps: 5,
  phase: 'replay',
  startedAt: 1_700_000_000_000,
  downloadedFiles: 0,
  queued: 0,
  ...over,
});

describe('decideRunClick：后台不忙', () => {
  it('没有任务在跑 → 直接放行，不弹任何东西', () => {
    expect(decideRunClick({ running: false }, 'script-A')).toEqual({ kind: 'go' });
  });
});

describe('decideRunClick：忙的是别的脚本（排队，话术不许漂）', () => {
  it('弹排队 confirm，点名正在跑的那个脚本', () => {
    const d = decideRunClick(running(), 'script-B');
    expect(d.kind).toBe('confirm');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.reason).toBe('queue-behind-other');
    expect(d.message).toContain('「千帆笔记」正在运行中');
    expect(d.message).toContain('这次会排在它后面');
    expect(d.message).toContain('自动接着跑');
    expect(d.message).toContain('不用你再点一次');
  });

  it('已经有人在排队时把排队数报出来', () => {
    const d = decideRunClick(running({ queued: 3 }), 'script-B');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.message).toContain('后面还排着 3 个');
  });

  it('没人排队时不说排队数（不出现「后面还排着 0 个」）', () => {
    const d = decideRunClick(running({ queued: 0 }), 'script-B');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.message).not.toContain('后面还排着');
  });

  it('话术与 2026-08-04d 真浏览器验过的那条逐字一致（抽函数不许改字）', () => {
    const d = decideRunClick(running({ scriptName: '长跑D', queued: 1 }), 'script-B');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.message).toBe(
      '「长跑D」正在运行中，后面还排着 1 个。\n\n' +
      '这次会排在它后面，等它跑完自动接着跑（不用你再点一次）。\n\n' +
      '要排队吗？'
    );
  });
});

describe('decideRunClick：忙的就是它自己（修①）', () => {
  it('不再静默放行 —— 必须弹 confirm', () => {
    const d = decideRunClick(running(), 'script-A');
    expect(d.kind).toBe('confirm');
  });

  it('走的是「重复」话术，不是「排队」话术', () => {
    const d = decideRunClick(running(), 'script-A');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.reason).toBe('duplicate-same-script');
    // 说清后果 + 指出正确做法（等横幅），而不是照搬撞车那套「要排队吗」
    expect(d.message).toContain('现在正在跑');
    expect(d.message).toContain('重复');
    expect(d.message).toContain('横幅');
    expect(d.message).toContain('取消');
    expect(d.message).not.toContain('要排队吗');
    expect(d.message).not.toContain('不用你再点一次');
  });

  it('这条不受排队数影响（重复就是重复，不拿排队数当理由）', () => {
    const d = decideRunClick(running({ queued: 4 }), 'script-A');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.reason).toBe('duplicate-same-script');
    expect(d.message).not.toContain('后面还排着');
  });
});

describe('decideRunClick：phase=starting 的隐身窗口也算忙（修②的判定面）', () => {
  it('tab 还在打开时点别的脚本 → 照样弹排队 confirm', () => {
    const d = decideRunClick(running({ phase: 'starting', doneSteps: 0, queued: 1 }), 'script-B');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.reason).toBe('queue-behind-other');
    expect(d.message).toContain('后面还排着 1 个');
  });

  it('tab 还在打开时点它自己 → 照样弹重复 confirm', () => {
    const d = decideRunClick(running({ phase: 'starting', doneSteps: 0 }), 'script-A');
    if (d.kind !== 'confirm') throw new Error('unreachable');
    expect(d.reason).toBe('duplicate-same-script');
  });

  it('draining 阶段同样算忙', () => {
    expect(decideRunClick(running({ phase: 'draining' }), 'script-B').kind).toBe('confirm');
  });
});

// ── 接线守门 ───────────────────────────────────────────────────────────
// 同 run-queue.test.ts 的做法：background/popup 在 node 里 import 不动
// （platform-report.ts 模块级就调 chrome.runtime.getManifest()），所以扫源码锁接线。

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const appSrc = readFileSync(join(SRC, 'popup', 'App.tsx'), 'utf8');
const runnerSrc = readFileSync(join(SRC, 'background', 'runner.ts'), 'utf8');
const messagesSrc = readFileSync(join(SRC, 'shared', 'messages.ts'), 'utf8');

describe('接线①：popup 的运行闸真的走了 run-gate', () => {
  it('App.tsx import 了 decideRunClick 并用它做判定', () => {
    expect(appSrc).toMatch(/import \{ decideRunClick \} from '\.\.\/shared\/run-gate'/);
    expect(appSrc).toMatch(/decideRunClick\(run, id\)/);
    expect(appSrc).toMatch(/gate\.kind === 'confirm' && !confirm\(gate\.message\)/);
  });

  it('旧的「只拦别的脚本」裸判定已经不存在（同脚本静默排队的口子堵上了）', () => {
    expect(appSrc).not.toMatch(/run\.running && run\.scriptId !== id/);
  });
});

describe('接线②：runner 在拿到队列位置那刻就对外可见', () => {
  it('有 starting 占位，且 acquire 之后立刻挂上', () => {
    expect(runnerSrc).toMatch(/let starting: \{[^}]*scriptId: string/);
    expect(runnerSrc).toMatch(/starting = \{ scriptId: script\.id, scriptName: script\.name/);
  });

  it('getRunState 在 active 还没建起来时报 phase=starting，并且带上排队数', () => {
    const gs = runnerSrc.slice(runnerSrc.indexOf('export function getRunState'));
    const body = gs.slice(0, gs.indexOf('\n}\n'));
    expect(body).toMatch(/if \(!starting\) return \{ running: false \}/);
    expect(body).toMatch(/phase: 'starting'/);
    // 隐身窗口里排队数也必须看得见 —— 这正是这次要修的「新表现」
    expect(body.match(/queued: runQueue\.waiting/g)?.length).toBe(2);
  });

  it('占位在 run 收尾时被摘掉（不会在收尾那几十毫秒闪回「正在打开页面」）', () => {
    expect(runnerSrc.match(/starting = null;/g)?.length).toBe(2);
  });

  it('RunPhase 里有 starting', () => {
    expect(messagesSrc).toMatch(/export type RunPhase = 'starting' \| 'replay' \| 'draining'/);
  });
});

describe('接线③：starting 阶段没有可中止的会话，中止键禁用', () => {
  it('RunningBanner 在 starting 时禁用中止并给出原因', () => {
    const rb = appSrc.slice(appSrc.indexOf('function RunningBanner'));
    const body = rb.slice(0, rb.indexOf('\n}\n'));
    expect(body).toMatch(/const starting = state\.phase === 'starting'/);
    expect(body).toMatch(/正在打开页面/);
    expect(body).toMatch(/disabled=\{starting\}/);
  });
});
