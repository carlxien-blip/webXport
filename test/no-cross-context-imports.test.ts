// 守门测试：inTabReplay 函数体内**不允许**引用任何来自外部模块 import 的标识符。
//
// 背景（v0.3.6 真事故）：上一次重构把 URL 提取逻辑抽到 src/background/url-extractor.ts，
// 然后在 inTabReplay 里 import 调用。所有 67 个 url-extractor 单测都过，看似没问题。
// 但 `chrome.scripting.executeScript({ func: inTabReplay })` 把函数序列化成字符串
// 注入到目标 tab 跑——**模块 import 不跟着过去**。Vite minify 后变成 `Pt`/`Tt`，
// 在京东页面里抛 `ReferenceError: Pt is not defined`，整个 API 重放炸掉。
//
// 这个测试逐行扫 inTabReplay 函数体，确保不再引用 import 进来的标识符。
// 如果未来有人觉得"抽出去更干净"再次踩坑，本测试会立刻红。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = join(__dirname, '..', 'src', 'background', 'api-replay.ts');
const source = readFileSync(FILE, 'utf8');

/** 从源码顶部抽出 import 进来的标识符名（去掉 type-only import）。 */
function extractImportedNames(src: string): string[] {
  const names: string[] = [];
  // 匹配 `import { a, b as c, d } from '...'` 形态——足够覆盖本文件
  const re = /^import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"][^'"]+['"]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    // 如果这一行就是 `import type {…}`，整段是 type-only，直接跳
    const full = m[0];
    if (/^import\s+type\b/.test(full)) continue;
    const inside = m[1];
    for (const raw of inside.split(',')) {
      const part = raw.trim();
      if (!part) continue;
      // 处理 `original as alias`：我们要的是真正的运行时名（alias）
      const aliasMatch = part.match(/\bas\s+([A-Za-z_$][\w$]*)\s*$/);
      const name = aliasMatch ? aliasMatch[1] : part.replace(/[^A-Za-z0-9_$]/g, '');
      if (name) names.push(name);
    }
  }
  return names;
}

/** 抽出 inTabReplay 函数体（粗暴但够用：从函数声明到下一个顶层 `^function ` 之前）。 */
function extractInTabReplayBody(src: string): string {
  const startIdx = src.indexOf('\nfunction inTabReplay(');
  if (startIdx < 0) throw new Error('找不到 inTabReplay 函数声明');
  // 找下一个顶层 function 声明（行首 `function `）作为结束边界
  const rest = src.slice(startIdx + 1);
  const nextFnMatch = rest.slice(1).match(/\n(?:async\s+)?function [A-Za-z_$]/);
  const endIdx = nextFnMatch ? startIdx + 1 + 1 + nextFnMatch.index! : src.length;
  return src.slice(startIdx, endIdx);
}

describe('inTabReplay 跨上下文隔离', () => {
  it('不应引用任何模块级 import 的标识符', () => {
    const imported = extractImportedNames(source);
    const body = extractInTabReplayBody(source);

    const referenced = imported.filter(name => {
      const wordRe = new RegExp(`(?<![A-Za-z0-9_$])${name}(?![A-Za-z0-9_$])`);
      return wordRe.test(body);
    });

    expect(referenced, [
      '🚨 inTabReplay 函数体内引用了模块 import 进来的标识符：',
      ...referenced.map(n => `   - ${n}`),
      '',
      'chrome.scripting.executeScript 只序列化函数源码，import 不会跟过去。',
      '在 JD/淘宝等目标 tab 上跑时会抛 ReferenceError。',
      '修法：把要用的代码**字面复制**到 inTabReplay 函数体内（不要 import）。',
    ].join('\n')).toEqual([]);
  });
});
