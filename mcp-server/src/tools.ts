import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { bridge } from './ws-bridge.js';

const DOWNLOADS_DIR = join(homedir(), 'Downloads');

export const TOOLS = [
  {
    name: 'list_scripts',
    description:
      'List all webxport scripts the user has recorded. Each script entry includes name, targetUrl, schedule (HH:mm or empty), archive folder, step count, the latest run summary if any, `params` (date parameters the script accepts), and `dateMode`.\n\n**`dateMode` is critical** — it tells you whether passing date params to run_script actually changes which day\'s data is returned:\n  - `"flexible"` → the latest successful run used API replay; date overrides are available, but a later API failure must still be reported\n  - `"fixed"` → script can only return data for the date range that was selected when recording. It cannot honor arbitrary date overrides. (Common on anti-bot-heavy platforms like Alimama/Tmall.)\n  - `"unknown"` → not yet determined. Date-flexibility is only unlocked once a script has succeeded via API replay, which by default happens only on platforms webxport has verified (小红书/天猫/抖音/京东/BigSeller). On other (newer) platforms a script defaults to click replay and stays `"rolling"`/`"fixed"` — passing arbitrary dates will not work unless the user switches that script to "试 API 直连" mode in the webxport popup.\n\nWhen the user asks for a specific date and the script is `"fixed"`, **tell them up front** that arbitrary dates are unavailable. Do not pass date overrides to a click-only script or treat its recorded dates as the requested range.\n\nEach param has { name, type, default, sample }: name is what you pass to run_script; default is the rolling expression ("yesterday") used when not specified; sample is what was captured at recording time.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'run_script',
    description:
      'Run a recorded webxport script by name. Use `params` to override the script\'s date parameters — e.g. `{ begin_date: "2026-05-12", end_date: "2026-05-14" }` to fetch a specific 3-day window. Accepted param names per script are returned by list_scripts. Param values may be absolute dates ("YYYY-MM-DD") or relative expressions ("yesterday", "today", "Nd_ago"). Unspecified params use their stored default. If a parameterized API run fails, the extension stops instead of falling back to a different date range. A completed export must include a downloaded file. The returned mode field reports the actual execution path. By default waits for the run to fully complete and returns absolute file paths of any downloaded files. Set waitForResult=false to fire-and-forget; in that case poll get_run_status. Most users have no profile set — then `profile` is unnecessary. Only when the user runs multiple stores (each in its own named Chrome) and the same script name exists in more than one, pass `profile` to disambiguate — use the non-null `profile` field returned by list_scripts.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Script name as returned by list_scripts (exact match).' },
        params: {
          type: 'object',
          description: 'Optional date parameter overrides. Keys must match the script\'s param names (see list_scripts). Values are date strings — "YYYY-MM-DD" preferred, or relative like "yesterday" / "3d_ago".',
          additionalProperties: { type: 'string' },
        },
        profile: {
          type: 'string',
          description: 'Optional store name (as returned by list_scripts `profile` field). Required only when the user runs multiple named stores and the same script name exists in more than one.',
        },
        waitForResult: {
          type: 'boolean',
          description: 'Default true. If true, this call blocks until the run finishes.',
          default: true,
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_runs',
    description:
      'Return the recent run history (up to 10 runs, newest first) for a single script (if name is given) or all scripts (if name omitted). Each run has startedAt, endedAt, status (success | failed | aborted), error message if failed, and absolute file paths.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Optional script name. If omitted, returns history for every script.' },
      },
      required: [],
    },
  },
  {
    name: 'get_run_status',
    description:
      'Returns whether a script is currently running. If yes, returns scriptName, current step / total steps, phase (replay or draining), startedAt timestamp, and number of files captured so far. If nothing is running, may include `lastRun` — the most recently finished run in this browser session, with `files` as absolute paths of the downloaded files (use these paths to read the files; do not guess paths).',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_recent_logs',
    description:
      'Fetch recent service-worker console logs from the webxport Chrome extension background. Use when a script run fails or behaves unexpectedly — the logs contain api-capture / api-replay debug breadcrumbs that show submit URLs, poll iterations, response snippets, etc. Default returns last 200 entries (newest last). Pass `levels: ["warn","error"]` to filter to problems only.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Max entries to return (default 200, max 500).',
        },
        levels: {
          type: 'array',
          items: { type: 'string', enum: ['log', 'warn', 'error'] },
          description: 'Optional: filter to specific log levels. Omit to get all.',
        },
      },
      required: [],
    },
  },
  {
    name: 'update_script_params',
    description:
      'Update the default values of a recorded script\'s date parameters. Use when the stored defaults are stale or wrong — e.g. a freshly recorded script has `default: "yesterday"` but you want it to pull "3d_ago" each day. Pass `params` as { paramName: newDefault } where newDefault is a relative expression ("yesterday", "today", "Nd_ago") or absolute "YYYY-MM-DD". Only the listed params are updated; other params keep their current default. Returns the updated param list.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Script name (exact match).' },
        params: {
          type: 'object',
          description: 'Param-name → new-default mapping. Keys must match existing param names from list_scripts.',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['name', 'params'],
    },
  },
  {
    name: 'set_schedule',
    description:
      'Set or clear the daily auto-run time for a recorded script. **The time is interpreted in the LOCAL TIMEZONE of the user\'s computer (the one running Chrome), NOT UTC.** If you don\'t know the user\'s timezone, ask them or look at the timezone field in the response of a previous call. Returns { name, schedule, timezone, nextRunAt } — `timezone` is the IANA name resolved on the user\'s machine (e.g. "Asia/Shanghai"); `nextRunAt` is an ISO-8601 UTC timestamp of when the script will next fire, so you can verify your interpretation. Pass timeOfDay = null or omit it to clear. Example use: "set 07:30" so a report is ready before the user arrives at their desk.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Script name as returned by list_scripts (exact match).' },
        timeOfDay: {
          type: ['string', 'null'],
          description: 'Time in "HH:mm" 24-hour format, **interpreted in the user\'s local timezone** (e.g. "07:30", "23:00"). Null or empty string clears the schedule.',
        },
      },
      required: ['name'],
    },
  },
];

interface RawScript {
  id: string;
  name: string;
  targetUrl: string;
  steps: { kind: string }[];
  archive: { folderName: string };
  schedule: { timeOfDay: string };
  createdAt: number;
  updatedAt: number;
  runs: RawRun[];
  apiParams?: RawApiParam[];
  /** 扩展端 stripDebugFields 只剥 _debugPosts，apiChains 实际会一起发过来——
   *  用来识别天猫自动更新模式（见 computeDateModeForMcp）。只取要用的 submit 字段。 */
  apiChains?: { submit?: { url?: string; bodyText?: string } }[];
  /** v0.2.x: Profile 归属。多 Profile 用户用来区分同名脚本。 */
  ownerProfileId?: string;
  ownerProfileLabel?: string;
}

interface RawApiParam {
  name: string;
  type: 'date' | 'date_slash' | 'date_yyyymmdd';
  paths: string[];
  default: string;
  sample: string;
}

interface RawRun {
  startedAt: number;
  endedAt: number;
  status: 'success' | 'failed' | 'aborted';
  error?: string;
  failedAtStep?: number;
  downloadedFiles: string[];
  /** v0.3.54+: 扩展在 run 收尾时按 download id 从 chrome.downloads 查回的**真实绝对
   *  路径**。有它就直接用；没有（老记录/老扩展）才退回 ~/Downloads + 相对路径的猜测。 */
  downloadedPaths?: string[];
  /** v0.3+: 这次跑用的重放模式——AI 据此判断「传日期是否真的起作用」 */
  mode?: 'api' | 'click' | 'click_fallback';
}

/** 扩展 get_run_status 在「没在跑」时捎带的上一次运行摘要（v0.3.54+；老扩展没有）。 */
interface RawLastRun {
  scriptName: string;
  status: 'success' | 'failed' | 'aborted';
  endedAt: number;
  error?: string;
  mode?: RawRun['mode'];
  downloadedFiles: string[];
  downloadedPaths?: string[];
}

/** 「这条脚本能不能调日期」推导。AI 看了这个就知道传 begin_date/end_date
 *  有没有用。逻辑：最近 5 次内有 mode='api' 的 success → flexible；否则 fixed。
 *  没 apiParams = 没识别出日期 → fixed。没跑过 = unknown。
 *  跟扩展端 src/shared/date-mode.ts 是镜像实现（mcp-server 独立包，不能 import）。 */
/** 天猫生意参谋「昨天」按钮录的报表 createReport body 带 isAutoUpdate:"1"/autoUpdateCycle，
 *  平台永远导昨天、无视传入日期。即便 API replay 成功也不是「可调日期」，强制 fixed。
 *  跟扩展端 src/shared/date-mode.ts isSycmAutoUpdateLocked 是镜像实现。 */
function isSycmAutoUpdateLocked(s: RawScript): boolean {
  for (const ch of s.apiChains ?? []) {
    const url = ch.submit?.url ?? '';
    if (!/sycm\.taobao\.com\/.*\/createReport/.test(url)) continue;
    const body = ch.submit?.bodyText;
    if (!body) continue;
    try {
      const b = JSON.parse(body) as Record<string, unknown>;
      if (b.isAutoUpdate === '1' || b.isAutoUpdate === 1 || 'autoUpdateCycle' in b) return true;
    } catch { /* 非 JSON */ }
  }
  return false;
}

function computeDateModeForMcp(s: RawScript): 'flexible' | 'fixed' | 'unknown' {
  if (!s.apiParams || s.apiParams.length === 0) return 'fixed';
  if (isSycmAutoUpdateLocked(s)) return 'fixed';
  const runs = s.runs ?? [];
  if (runs.length === 0) return 'unknown';
  const recentSuccesses = runs.slice(0, 5).filter(r => r.status === 'success');
  if (recentSuccesses.length === 0) return 'unknown';
  const last = recentSuccesses[0];
  if (last.mode === 'api') return 'flexible';
  if (last.mode === 'click' || last.mode === 'click_fallback') return 'fixed';
  return 'unknown';
}

interface LogEntry {
  level: 'log' | 'warn' | 'error';
  ts: number;
  message: string;
}

function absolutize(relativePath: string): string {
  return join(DOWNLOADS_DIR, relativePath);
}

/** 文件的绝对路径：扩展查回的真实落点（downloadedPaths）优先——用户改过 Chrome
 *  「下载内容位置」或扩展下载子目录时，~/Downloads + 相对路径这套猜测是错的。
 *  只有老记录/老扩展没带 downloadedPaths 时才退回猜测。 */
function absoluteFiles(files: string[], realPaths?: string[]): string[] {
  return realPaths && realPaths.length > 0 ? realPaths : files.map(absolutize);
}

function summarizeRun(run: RawRun) {
  return {
    startedAt: new Date(run.startedAt).toISOString(),
    endedAt: new Date(run.endedAt).toISOString(),
    durationSeconds: Math.round((run.endedAt - run.startedAt) / 1000),
    status: run.status,
    error: run.error,
    failedAtStep: run.failedAtStep,
    mode: run.mode,
    files: absoluteFiles(run.downloadedFiles, run.downloadedPaths),
  };
}

function summarizeScript(s: RawScript) {
  const dateMode = computeDateModeForMcp(s);
  // 归档目录：最近一次 run 带回了真实绝对路径就用它的所在目录（真相），
  // 否则退回 ~/Downloads/webxport/… 的老猜测（用户没改过下载位置时是对的）。
  const realPath = s.runs?.find((r) => r.downloadedPaths?.length)?.downloadedPaths?.[0];
  return {
    name: s.name,
    targetUrl: s.targetUrl,
    stepCount: s.steps.length,
    schedule: s.schedule.timeOfDay || null,
    archiveFolder: realPath ? `${dirname(realPath)}/` : `~/Downloads/webxport/${s.archive.folderName}/`,
    params: (s.apiParams ?? []).map((p) => ({
      name: p.name,
      type: p.type,
      default: p.default,
      sample: p.sample,
    })),
    /** 关键字段——告诉 AI 传 begin/end_date 实际能不能起作用。
     *  'flexible' → 传任意日期都会拿到对应数据（API replay 跑通）
     *  'fixed'    → 传参数没用，永远拿录制时选的日期范围（只能 click replay）
     *  'unknown'  → 还没跑过，先 run_script 一次自动判定 */
    dateMode,
    latestRun: s.runs[0] ? summarizeRun(s.runs[0]) : null,
    // 多 Profile 用户区分同名脚本用：店1 / 店2 / 跨境账号 等
    profile: s.ownerProfileLabel ?? null,
  };
}

/** 在所有连上的 Chrome 里找指定名字的脚本，返回该路由到哪条连接。
 *  路由规则（profile opt-in 后）：
 *    - 未命名连接（用户没起店名）→ 接受它本地有的任何同名脚本
 *    - 命名连接（起了店名）→ 只接受 owner == 本店名 的脚本（隔离，不接别店副本）
 *  消歧：显式 profile 优先；没传且唯一 → 用它；没传且多份 → 抛错让 AI 指定。 */
async function resolveScriptTarget(
  scriptName: string,
  explicitProfile: string | undefined
): Promise<{ connectionId: string; profileLabel: string }> {
  const perConn = await bridge.callAll('list_scripts', {});
  const conns = new Map(bridge.listConnections().map((c) => [c.connectionId, c]));
  const candidates: { connectionId: string; profileLabel: string }[] = [];
  for (const [connId, outcome] of perConn) {
    if (!outcome.ok) continue;
    const conn = conns.get(connId);
    if (!conn) continue;
    const named = conn.profileId !== '';
    const scripts = outcome.result as RawScript[];
    for (const s of scripts) {
      if (s.name !== scriptName) continue;
      if (named && s.ownerProfileId !== conn.profileId) continue;
      candidates.push({ connectionId: connId, profileLabel: conn.profileLabel });
      break;
    }
  }
  if (candidates.length === 0) {
    throw new Error(`找不到名为「${scriptName}」的脚本（在所有连上的 Chrome 里都没有）`);
  }
  if (explicitProfile) {
    const matched = candidates.find(
      (c) => c.profileLabel === explicitProfile || c.connectionId === explicitProfile
    );
    if (!matched) {
      const all = candidates.map((c) => c.profileLabel).join(' / ');
      throw new Error(`脚本「${scriptName}」存在于：${all}，没有匹配 "${explicitProfile}" 的`);
    }
    return matched;
  }
  if (candidates.length > 1) {
    const all = candidates.map((c) => c.profileLabel).join(' / ');
    throw new Error(
      `脚本「${scriptName}」在多个 Chrome 都能跑：${all}。多店请在每个 Chrome 的 webXport popup 顶部起不同店名，再传 profile 参数指定（例：profile: "${candidates[0].profileLabel}"）`
    );
  }
  return candidates[0];
}

export async function handleTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'list_scripts': {
      // 跨所有连上的 Chrome 聚合脚本。云同步会让每个 Chrome 都有全部脚本副本，
      // 按连接的 profile 命名状态决定可见性 + 用 script.id 去重：
      //   - 命名连接（起了店名）→ 只露 owner == 本店名 的脚本（多店隔离）
      //   - 未命名连接 → 露它本地有的一切（无 profile 的用户看到全部脚本）
      // 命名连接先认领（owner 精确匹配），未命名连接再补剩下的，避免重复。
      const perConn = await bridge.callAll('list_scripts', {});
      const conns = new Map(bridge.listConnections().map((c) => [c.connectionId, c]));
      // named 连接排前面，保证带 owner 的脚本归到正确的店、未命名不抢
      const ordered = [...perConn.entries()].sort(
        (a, b) => (conns.get(a[0])?.profileId ? 0 : 1) - (conns.get(b[0])?.profileId ? 0 : 1)
      );
      const merged: ReturnType<typeof summarizeScript>[] = [];
      const seen = new Set<string>();
      // 被店铺名隔离挡掉的脚本——只在最终一条都没露出来时拿来给 AI 提示，
      // 避免"popup 里看得见、AI 却收到空列表，误判成没录脚本 / 让用户重导入"。
      const filteredByProfile = new Map<string, { name: string; owner: string }>();
      for (const [connId, outcome] of ordered) {
        if (!outcome.ok) continue;
        const conn = conns.get(connId);
        if (!conn) continue;
        const named = conn.profileId !== '';
        const scripts = outcome.result as RawScript[];
        for (const s of scripts) {
          if (named && s.ownerProfileId !== conn.profileId) {
            filteredByProfile.set(s.id, {
              name: s.name,
              owner: s.ownerProfileLabel ?? s.ownerProfileId ?? '(未命名)',
            });
            continue;
          }
          if (seen.has(s.id)) continue;
          seen.add(s.id);
          merged.push(summarizeScript(s));
        }
      }
      if (merged.length > 0) return merged;
      // 一条都没露出来，但本地其实有脚本被店铺名隔离挡掉 → 告诉 AI 真相。
      if (filteredByProfile.size > 0) {
        const hidden = [...filteredByProfile.values()];
        const names = hidden.map((f) => `「${f.name}」(归属店名：${f.owner})`).join('、');
        const activeProfiles = [...conns.values()]
          .filter((c) => c.profileId)
          .map((c) => c.profileLabel)
          .join(' / ');
        return {
          scripts: [],
          notice:
            `本地有 ${hidden.length} 条脚本，但因「店铺名隔离」对当前 Chrome 不可见：${names}。` +
            `当前 Chrome 的店铺名是「${activeProfiles}」，只有归属店名与之完全一致的脚本才会暴露给 AI。` +
            `这不是"没录脚本"——不要让用户重新导入。让用户在 webXport popup 顶部点「取消」清掉店铺名` +
            `（一个 Chrome 切多店的用法就该不设店铺名），或把店铺名改成与脚本归属一致即可。`,
        };
      }
      return merged;
    }
    case 'run_script': {
      const scriptName = args.name as string;
      const wait = (args.waitForResult as boolean | undefined) ?? true;
      const userParams = (args.params as Record<string, string> | undefined) ?? {};
      const explicitProfile = args.profile as string | undefined;
      const timeoutMs = wait ? 5 * 60_000 + 30_000 : 5_000;

      // 找到该 name 在哪个 Profile 下，路由到对应连接。多 Profile 用户场景：
      //   同名脚本可能在多个 Profile 各有一份（云同步导致），需要靠 profile
      //   参数消歧；只有一份就直接路由。
      const target = await resolveScriptTarget(scriptName, explicitProfile);

      const result = (await bridge.callOne(
        target.connectionId,
        'run_script',
        { name: scriptName, waitForResult: wait, params: userParams },
        timeoutMs
      )) as RawRun | { started: true };

      if ('started' in result) return { started: true, profile: target.profileLabel };

      return {
        status: result.status,
        error: result.error,
        failedAtStep: result.failedAtStep,
        mode: result.mode,
        files: absoluteFiles(result.downloadedFiles ?? [], result.downloadedPaths),
        profile: target.profileLabel,
      };
    }
    case 'get_runs': {
      const scriptName = args.name as string | undefined;
      // 单脚本：找它所在 Profile 调一次；不指定脚本：跨 Profile 聚合
      if (scriptName) {
        const explicitProfile = args.profile as string | undefined;
        const target = await resolveScriptTarget(scriptName, explicitProfile);
        const data = (await bridge.callOne(target.connectionId, 'get_runs', { name: scriptName })) as {
          runs: RawRun[];
        };
        return data.runs.map(summarizeRun);
      }
      const perConn = await bridge.callAll('get_runs', { name: undefined });
      const connLabels = new Map(bridge.listConnections().map((c) => [c.connectionId, c.profileLabel]));
      const merged: { name: string; profile: string; runs: ReturnType<typeof summarizeRun>[] }[] = [];
      for (const [connId, outcome] of perConn) {
        if (!outcome.ok) continue;
        const list = outcome.result as { name: string; runs: RawRun[] }[];
        const label = connLabels.get(connId) ?? connId.slice(0, 6);
        for (const entry of list) {
          merged.push({
            name: entry.name,
            profile: label,
            runs: entry.runs.map(summarizeRun),
          });
        }
      }
      return merged;
    }
    case 'get_run_status': {
      // 跨 Profile 聚合：任何一个 Profile 在跑都报告
      const perProfile = await bridge.callAll('get_run_status', {});
      const running: unknown[] = [];
      let lastRun: RawLastRun | undefined;
      for (const [, outcome] of perProfile) {
        if (!outcome.ok) continue;
        const state = outcome.result as { running: boolean; lastRun?: RawLastRun };
        if (state.running) running.push(state);
        else if (state.lastRun && (!lastRun || state.lastRun.endedAt > lastRun.endedAt)) {
          lastRun = state.lastRun;
        }
      }
      if (running.length === 0) {
        // 没在跑：捎上最近一次跑完的结果（v0.3.54+ 扩展才有），files 是真实绝对路径
        // —— waitForResult=false 轮询的 AI 不用再翻 get_runs 找文件。
        if (!lastRun) return { running: false };
        return {
          running: false,
          lastRun: {
            scriptName: lastRun.scriptName,
            status: lastRun.status,
            endedAt: new Date(lastRun.endedAt).toISOString(),
            error: lastRun.error,
            mode: lastRun.mode,
            files: absoluteFiles(lastRun.downloadedFiles ?? [], lastRun.downloadedPaths),
          },
        };
      }
      if (running.length === 1) return running[0];
      return { running: true, concurrentRuns: running };
    }
    case 'update_script_params': {
      const scriptName = args.name as string;
      const paramOverrides = (args.params as Record<string, string> | undefined) ?? {};
      const explicitProfile = args.profile as string | undefined;
      const target = await resolveScriptTarget(scriptName, explicitProfile);
      return await bridge.callOne(target.connectionId, 'update_script_params', {
        name: scriptName,
        params: paramOverrides,
      });
    }
    case 'get_recent_logs': {
      const limit = (args.limit as number | undefined) ?? 200;
      const levels = args.levels as string[] | undefined;
      // 日志按 Profile 加前缀聚合——调试多 Profile 时方便看哪条日志来自哪个 Profile
      const perConn = await bridge.callAll('get_recent_logs', { limit, levels });
      const connLabels = new Map(bridge.listConnections().map((c) => [c.connectionId, c.profileLabel]));
      const merged: { profile: string; entries: LogEntry[] }[] = [];
      for (const [connId, outcome] of perConn) {
        if (!outcome.ok) continue;
        merged.push({
          profile: connLabels.get(connId) ?? connId.slice(0, 6),
          entries: outcome.result as LogEntry[],
        });
      }
      return merged;
    }
    case 'set_schedule': {
      const scriptName = args.name as string;
      const rawTime = args.timeOfDay as string | null | undefined;
      const explicitProfile = args.profile as string | undefined;
      const target = await resolveScriptTarget(scriptName, explicitProfile);
      return await bridge.callOne(target.connectionId, 'set_schedule', {
        name: scriptName,
        timeOfDay: rawTime ?? null,
      });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
