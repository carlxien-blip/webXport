#!/usr/bin/env npx tsx
// 离线 replay 验证器。
//
// 输入：诊断包 JSON（来自 /api/diagnostics/report 的 payload 字段）
// 输出：每条 chain 在「老规则 vs 新规则」下 pickPollTemplate 的行为对比
//
// 用途：
//   1. 给我们（开发者）快速确认"某个诊断包是不是 v0.2 那个 bug 已经修了的 case"
//   2. 后续 agent 自动维修管线的「自动验证」环节——agent 改完 rules.ts 后跑这个
//      脚本，看新规则是否真的把失败诊断包推到不同 poll 端点
//
// 局限：
//   - 只验证 pickPollTemplate 这一层。chain 检测本身要 detectChain，但 detectChain
//     需要全量 CapturedRequest（含 response body），诊断包只有 sanitized 版本
//   - 不能验证"修完到底能不能跑通"——那要靠测试 Mac 真机回放
//
// CLI 用法：
//   npx tsx scripts/replay-validator.ts <diag.json>           # 人读
//   npx tsx scripts/replay-validator.ts <diag.json> --json    # 给 agent 解析

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';
import {
  pickPollTemplate,
  DEFAULT_POLL_PICKER_RULES,
  LEGACY_POLL_PICKER_RULES,
  type PollLike,
  type PickedPoll,
} from '../src/shared/poll-picker';

interface SanitizedReq {
  host: string;
  path: string;
  method: string;
  contentType?: string;
  bodyKeys?: string[];
  queryKeys?: string[];
}

interface SanitizedChain {
  confidence: 'high' | 'medium' | 'low';
  submit?: SanitizedReq;
  polls: SanitizedReq[];
  final: SanitizedReq;
  reasons: string[];
}

interface DiagnosticPayload {
  chains: SanitizedChain[];
  logs?: Array<{ level: string; ts: string; message: string }>;
}

interface ChainVerdict {
  chainIndex: number;
  domain: string;
  pollCount: number;
  polls: Array<{ method: string; path: string }>;
  legacyPick: PickedPoll | null;
  currentPick: PickedPoll | null;
  changed: boolean;
  /** 从 logs 里抓出来的"v0.2 实际选了什么"——用来交叉验证 */
  loggedPick: string | null;
}

interface ValidatorReport {
  fixture: string;
  chainCount: number;
  verdicts: ChainVerdict[];
  summary: {
    chainsChangedByNewRules: number;
    chainsUnchanged: number;
    likelyFixedBy: 'new_rules' | 'no_change' | 'mixed';
  };
}

function sanitizedToPollLike(p: SanitizedReq): PollLike {
  return {
    url: `https://${p.host}${p.path}`,
    method: p.method,
  };
}

function extractLoggedPick(logs: DiagnosticPayload['logs']): string | null {
  if (!logs) return null;
  // 找 "picked poll template: <url>" 这行
  const re = /picked poll template:\s*(\S+)/i;
  for (const l of logs) {
    const m = re.exec(l.message);
    if (m) return m[1];
  }
  return null;
}

function validate(diag: DiagnosticPayload, fixture: string): ValidatorReport {
  const loggedPick = extractLoggedPick(diag.logs);
  const verdicts: ChainVerdict[] = [];

  diag.chains.forEach((chain, chainIndex) => {
    const polls = chain.polls.map(sanitizedToPollLike);
    const legacyPick = pickPollTemplate(polls, LEGACY_POLL_PICKER_RULES);
    const currentPick = pickPollTemplate(polls, DEFAULT_POLL_PICKER_RULES);
    const changed =
      (legacyPick?.url ?? null) !== (currentPick?.url ?? null) ||
      (legacyPick?.reason ?? null) !== (currentPick?.reason ?? null);

    verdicts.push({
      chainIndex,
      domain: chain.submit?.host ?? chain.final?.host ?? '?',
      pollCount: chain.polls.length,
      polls: chain.polls.map(p => ({ method: p.method, path: p.path })),
      legacyPick,
      currentPick,
      changed,
      loggedPick: chainIndex === 0 ? loggedPick : null,
    });
  });

  const chainsChangedByNewRules = verdicts.filter(v => v.changed).length;
  const chainsUnchanged = verdicts.length - chainsChangedByNewRules;
  const likelyFixedBy: ValidatorReport['summary']['likelyFixedBy'] =
    chainsChangedByNewRules === 0
      ? 'no_change'
      : chainsChangedByNewRules === verdicts.length
        ? 'new_rules'
        : 'mixed';

  return {
    fixture,
    chainCount: diag.chains.length,
    verdicts,
    summary: { chainsChangedByNewRules, chainsUnchanged, likelyFixedBy },
  };
}

function prettyPrint(r: ValidatorReport): void {
  console.log(`\n=== 离线 replay 验证：${r.fixture} ===`);
  console.log(`chains: ${r.chainCount}\n`);
  for (const v of r.verdicts) {
    console.log(`--- chain #${v.chainIndex} (${v.domain}) ---`);
    console.log(`  polls (${v.pollCount}):`);
    v.polls.forEach((p, i) => console.log(`    [${i}] ${p.method} ${p.path}`));
    console.log(`  老规则 picks:  ${pickToStr(v.legacyPick)}`);
    console.log(`  新规则 picks:  ${pickToStr(v.currentPick)}`);
    if (v.loggedPick) {
      console.log(`  实际日志中:    ${v.loggedPick.replace(/^https?:\/\/[^/]+/, '')}`);
    }
    console.log(`  行为是否改变: ${v.changed ? '✅ 是' : '❌ 否'}`);
    console.log();
  }
  console.log(`=== 汇总 ===`);
  console.log(`  新规则改变了 ${r.summary.chainsChangedByNewRules}/${r.chainCount} 条 chain 的 poll 选择`);
  console.log(`  判定: ${r.summary.likelyFixedBy}`);
  console.log();
}

function pickToStr(p: PickedPoll | null): string {
  if (!p) return '(无 poll)';
  try {
    return `[${p.index}] ${new URL(p.url).pathname}  (reason=${p.reason})`;
  } catch {
    return `[${p.index}] ${p.url}  (reason=${p.reason})`;
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────
const args = argv.slice(2);
if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.error('用法: npx tsx scripts/replay-validator.ts <diag.json> [--json]');
  exit(1);
}

const diagPath = args[0];
const jsonOut = args.includes('--json');

let raw: string;
try {
  raw = readFileSync(diagPath, 'utf-8');
} catch (e) {
  console.error(`读取诊断包失败: ${(e as Error).message}`);
  exit(2);
}

let diag: DiagnosticPayload;
try {
  diag = JSON.parse(raw);
} catch (e) {
  console.error(`JSON 解析失败: ${(e as Error).message}`);
  exit(3);
}

if (!Array.isArray(diag.chains)) {
  console.error('诊断包缺 chains 字段');
  exit(4);
}

const report = validate(diag, diagPath);
if (jsonOut) {
  console.log(JSON.stringify(report, null, 2));
} else {
  prettyPrint(report);
}
