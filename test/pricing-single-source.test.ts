// 定价「真相唯一性」的漂移锁(2026-08-10 Carl 立:定价只住一个家,别处引用不复制)。
//
// 三个家、两个仓库:
//   - 人读的 canon    = docs/scope.md「付费墙」节
//   - 扩展代码里的值   = src/shared/pricing.ts   ← 本测试盯这两个必须一致
//   - 站侧代码里的值   = webxport-site lib/pricing.ts(跨仓,这里够不着,只能靠 canon 那句路由提醒人)
//
// 为什么值得上锁:2026-08 早鸟停售,价格散在 popup / license.ts / mcp-bridge / api-base
// 四处各写各的,漏到 0.3.54 才清干净。散着写就必然漏。

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  MONTHLY_PRICE,
  LIFETIME_PRICE,
  MONTHLY_LABEL,
  LIFETIME_LABEL,
  PRICING_SUMMARY,
  PRICING_SENTENCE,
} from '../src/shared/pricing';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const scope = read('docs', 'scope.md');
/** scope.md 里「新用户两档，二选一」那一行 = canon 的价格出处。 */
const canonLine = scope.split('\n').find((l) => l.includes('新用户两档')) ?? '';

describe('扩展侧的值 vs docs/scope.md canon（漂移即红）', () => {
  it('前提：canon 那行找得到（改写 scope.md 时别把这行的形状改没了）', () => {
    expect(canonLine).toMatch(/¥[\d.]+\s*\/\s*月订阅/);
    expect(canonLine).toMatch(/¥\d+\s*一次性买断/);
  });

  it('月付价与 canon 一致', () => {
    const m = canonLine.match(/¥([\d.]+)\s*\/\s*月订阅/);
    expect(m?.[1]).toBe(MONTHLY_PRICE);
  });

  it('买断价与 canon 一致', () => {
    const m = canonLine.match(/¥([\d.]+)\s*一次性买断/);
    expect(m?.[1]).toBe(LIFETIME_PRICE);
  });

  it('canon 节里写清了三处同步的路由（给未来的人和 worker 看的）', () => {
    const section = scope.slice(scope.indexOf('## 付费墙'), scope.indexOf('## 退款操作'));
    expect(section).toContain('src/shared/pricing.ts');
    expect(section).toContain('lib/pricing.ts');
    expect(section).toMatch(/改价必须三处同步/);
  });

  it('分销折扣价只在 canon 里、不进扩展(它是站侧人工收款口径)', () => {
    expect(scope).toContain('¥169');
    expect(read('src', 'shared', 'pricing.ts')).not.toContain('169');
  });
});

describe('组合串就是拿常量拼的（改一个数字，全界面跟着变）', () => {
  it('标签与摘要含当前价', () => {
    expect(MONTHLY_LABEL).toBe(`¥${MONTHLY_PRICE}/月`);
    expect(LIFETIME_LABEL).toBe(`¥${LIFETIME_PRICE} 买断`);
    expect(PRICING_SUMMARY).toBe(`${MONTHLY_LABEL} 或 ${LIFETIME_LABEL}`);
    expect(PRICING_SENTENCE).toContain(MONTHLY_PRICE);
    expect(PRICING_SENTENCE).toContain(LIFETIME_PRICE);
  });

  it('说人话 canon：没有破折号、没有 emoji、没有 license 黑话', () => {
    for (const s of [PRICING_SUMMARY, PRICING_SENTENCE]) {
      expect(s).not.toContain('——');
      expect(s).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
      expect(s).not.toMatch(/license|plan|tier/i);
    }
  });
});

describe('唯一家：别的源码文件不许再自己写价格数字', () => {
  const PRICE_NUMBERS = /49\.9|29\.9|4990|19900|2990|¥\s*199\b/;
  const files = [
    ['src', 'popup', 'App.tsx'],
    ['src', 'background', 'license.ts'],
    ['src', 'background', 'mcp-bridge.ts'],
    ['src', 'background', 'scheduler.ts'],
    ['src', 'shared', 'api-base.ts'],
    ['mcp-server', 'src', 'tools.ts'],
    ['mcp-server', 'src', 'ws-bridge.ts'],
  ];

  it.each(files.map((f) => [f.join('/'), f] as const))('%s 不含价格数字', (_name, parts) => {
    expect(read(...parts)).not.toMatch(PRICE_NUMBERS);
  });

  it('提到价格的三处真的 import 了唯一家（不是自己拼串）', () => {
    expect(read('src', 'popup', 'App.tsx')).toMatch(/from '\.\.\/shared\/pricing'/);
    expect(read('src', 'background', 'license.ts')).toMatch(/from '\.\.\/shared\/pricing'/);
    expect(read('src', 'background', 'mcp-bridge.ts')).toMatch(/from '\.\.\/shared\/pricing'/);
  });

  it('早鸟价在扩展源码里彻底归零（停售的历史档，界面不该再出现）', () => {
    for (const parts of files) expect(read(...parts)).not.toContain('49.9');
  });
});

describe('README / marketing 只给指针，不抄数字', () => {
  it('README 付费节指向 canon 且不写金额', () => {
    const readme = read('README.md');
    const section = readme.slice(readme.indexOf('## 付费'));
    expect(section).toContain('docs/scope.md');
    expect(section).toContain('src/shared/pricing.ts');
    expect(section).not.toMatch(/49\.9|29\.9|¥\s*199\b/);
  });

  it('marketing「当前定价」节不再复制金额（历史提案 / 对照表快照除外，已标注）', () => {
    const mk = read('docs', 'marketing.md');
    const section = mk.slice(mk.indexOf('### 当前'), mk.indexOf('### TaskMagic 锚定对照'));
    expect(section).toContain('scope.md');
    expect(section).not.toMatch(/49\.9|29\.9|¥\s*199\b/);
  });

  it('白名单处标了「历史/快照」，不会被当成现行口径', () => {
    const mk = read('docs', 'marketing.md');
    expect(mk).toMatch(/历史提案,非现行/);
    expect(mk).toMatch(/2026-08-10 从 canon 抄下来的快照/);
    expect(read('docs', 'v0.2-api-replay.md')).toMatch(/本节为历史设计稿/);
  });
});
