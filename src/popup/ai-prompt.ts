// 「复制 AI 调用说明」生成的文本。
//
// 用户的痛点：手动跑通了 2 个 Profile 拉 2 个店的数据，但不知道怎么让 AI agent
// （Claude Code / Cursor / 龙虾 等）按这个流程跑——他粘到 AI 里 AI 说"做不到"。
//
// 实际上 AI 只是不知道我有 webXport MCP server 这事。这段文字解决：
//   1. 告诉 AI「你有 webXport MCP」
//   2. 告诉 AI 「我有哪些脚本（含店铺归属 + 日期能不能调）」
//   3. 给 2-3 个调用示例让它依葫芦画瓢

import type { Script } from '../shared/types';
import { computeDateMode, dateModeLabel } from '../shared/date-mode';

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function lastRunSummary(s: Script): string {
  const r = s.runs?.[0];
  if (!r) return '未运行';
  if (r.status === 'success') return `上次成功 (${r.downloadedFiles?.length ?? 0} 个文件)`;
  if (r.status === 'failed') return `上次失败：${r.error?.slice(0, 60) ?? '未知'}`;
  return r.status;
}

export function buildAiPrompt(scripts: Script[]): string {
  const lines: string[] = [];

  lines.push('# 我有 webXport，请用 MCP 帮我跑');
  lines.push('');
  lines.push('我用 webXport 这个 Chrome 扩展，把我已经登录好的电商/自媒体后台数据「录」成了 AI 能调的工具——通过 MCP 暴露给你。');
  lines.push('');
  lines.push('如果你的 AI 客户端还没配 webXport MCP server：让用户先去 https://webxport.cn/setup 配一下再来。');
  lines.push('');
  lines.push('## 你手上有 4 个工具');
  lines.push('- `list_scripts()` — 列出我的所有脚本（已经在下面贴给你了，但你也可以重新拉）');
  lines.push('- `run_script(scriptId, params?)` — 跑指定脚本。可调日期的脚本能传日期参数');
  lines.push('- `get_runs(scriptId?)` — 看运行历史');
  lines.push('- `get_run_status(runId)` — 看具体一次运行的状态');
  lines.push('');

  if (scripts.length === 0) {
    lines.push('## 我现在还没录任何脚本');
    lines.push('告诉我"先去 Chrome 工具栏点 webXport 图标录一个脚本"。');
  } else {
    lines.push(`## 我目前的 ${scripts.length} 个脚本`);
    lines.push('');
    lines.push('| ID | 名字 | 平台 | 店铺 | 日期可调？| 上次状态 |');
    lines.push('|---|---|---|---|---|---|');
    for (const s of scripts) {
      const mode = computeDateMode(s);
      const label = dateModeLabel(mode).text;
      const store = s.ownerProfileLabel || '(未设店名)';
      const id = s.id.slice(0, 8);
      const name = s.name.replace(/\|/g, '\\|');
      lines.push(`| \`${id}\` | ${name} | ${hostnameOf(s.targetUrl)} | ${store} | ${label} | ${lastRunSummary(s)} |`);
    }
    lines.push('');

    // 提取出现过的店铺名集合，提示多店场景
    const stores = Array.from(new Set(scripts.map(s => s.ownerProfileLabel).filter(Boolean) as string[]));
    if (stores.length > 1) {
      lines.push('## 多店铺说明');
      lines.push(`我有 ${stores.length} 个店铺：${stores.map(s => `「${s}」`).join('、')}。`);
      lines.push('每个店是一个独立的 Chrome Profile（不同账号登的）——上面表格里"店铺"列告诉你这个脚本属于哪个店。');
      lines.push('跑哪个店的数据就调对应 scriptId，不会串店。');
      lines.push('');
    }
  }

  lines.push('## 几条用 webXport 的纪律');
  lines.push('- **可调日期** 的脚本可以传 `date` / `startDate` / `endDate` 参数（试一下，MCP server 会校验）；**固定日期** 的不能改，每天都拉录制时那一天');
  lines.push('- 报错时直接把错误信息告诉用户，**不要瞎重试**——多半是平台改了、登录态过期、或参数不对，重试只会浪费时间');
  lines.push('- 长任务（大报表、异步导出）可能要几十秒，**`run_script` 返回 runId 后用 `get_run_status(runId)` 轮询**，不要假死等');
  lines.push('');

  lines.push('## 常见任务怎么调');
  lines.push('- 「拉昨天的 X 数据」→ 找 `domain` 匹配的可调日期脚本，调 `run_script(scriptId, {date: "yesterday"})`');
  lines.push('- 「2 个店今天的数据都跑一下」→ 找到两个店各自的 scriptId，并行调 `run_script`，最后汇总');
  lines.push('- 「看看 X 脚本最近跑得怎么样」→ `get_runs(scriptId)`');
  lines.push('');
  lines.push('现在开始按用户的需求干活。');

  return lines.join('\n');
}
