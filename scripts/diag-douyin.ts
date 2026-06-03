#!/usr/bin/env npx tsx
// 模拟 applyValuesToChains 对 抖音电商罗盘 脚本的 substitution，看 URL 是否
// 真的被改成用户传的日期。用来验证「URL 替换是不是真的对的」——是的话
// bug 在服务器/bdms 层；不是的话 bug 在我们 substitution 代码。

import { readFileSync } from 'node:fs';
import { applyValuesToChains, resolveValues } from '../src/background/api-params';
import type { Script } from '../src/shared/types';

const raw = readFileSync('/tmp/douyin-script.json', 'utf-8');
const script: Script = JSON.parse(raw);

console.log('Script:', script.name);
console.log('apiParams:', script.apiParams?.map(p => `${p.name}(${p.type})`).join(', '));
console.log();

const userParams = { begin_date: '2026-05-27', end_date: '2026-05-27' };
const resolved = resolveValues(script.apiParams ?? [], userParams);
console.log('Resolved values:', resolved);
console.log();

const before = script.apiChains?.[0]?.final?.url;
const after = applyValuesToChains(script.apiChains ?? [], script.apiParams ?? [], resolved)[0]?.final?.url;

if (!before || !after) {
  console.error('Chain missing final URL');
  process.exit(1);
}

const beforeUrl = new URL(before);
const afterUrl = new URL(after);

function decode(u: URL, k: string) {
  return u.searchParams.get(k) ?? '(missing)';
}

console.log('--- file_name ---');
console.log('BEFORE:', decode(beforeUrl, 'file_name'));
console.log('AFTER :', decode(afterUrl, 'file_name'));
console.log();

console.log('--- req_json_str ---');
console.log('BEFORE:', decode(beforeUrl, 'req_json_str'));
console.log('AFTER :', decode(afterUrl, 'req_json_str'));
console.log();

console.log('--- diff summary ---');
const changed = before !== after;
console.log('Full URL changed?', changed);
if (changed) {
  console.log('verdict: substitution IS applied. Bug must be in bdms re-signing / server-side filter.');
} else {
  console.log('verdict: substitution is NOT applied. Bug is in our substitution code.');
}
