import { homedir } from 'node:os';
import { join } from 'node:path';
import { bridge } from './ws-bridge.js';

const DOWNLOADS_DIR = join(homedir(), 'Downloads');

export const TOOLS = [
  {
    name: 'list_scripts',
    description:
      'List all webxport scripts the user has recorded. Each script entry includes name, targetUrl, schedule (HH:mm or empty), archive folder, step count, the latest run summary if any, and `params` — the list of date parameters that script accepts (pass these via run_script). Each param has { name, type, default, sample }: name is what you pass; default is the rolling expression ("yesterday") used when not specified; sample is what was captured at recording time.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'run_script',
    description:
      'Run a recorded webxport script by name. Use `params` to override the script\'s date parameters — e.g. `{ begin_date: "2026-05-12", end_date: "2026-05-14" }` to fetch a specific 3-day window. Accepted param names per script are returned by list_scripts. Param values may be absolute dates ("YYYY-MM-DD") or relative expressions ("yesterday", "today", "Nd_ago"). Unspecified params use their stored default. By default waits for the run to fully complete and returns absolute file paths of any downloaded files. Set waitForResult=false to fire-and-forget; in that case poll get_run_status.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Script name as returned by list_scripts (exact match).' },
        params: {
          type: 'object',
          description: 'Optional date parameter overrides. Keys must match the script\'s param names (see list_scripts). Values are date strings — "YYYY-MM-DD" preferred, or relative like "yesterday" / "3d_ago".',
          additionalProperties: { type: 'string' },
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
      'Returns whether a script is currently running. If yes, returns scriptName, current step / total steps, phase (replay or draining), startedAt timestamp, and number of files captured so far.',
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
}

function absolutize(relativePath: string): string {
  return join(DOWNLOADS_DIR, relativePath);
}

function summarizeRun(run: RawRun) {
  return {
    startedAt: new Date(run.startedAt).toISOString(),
    endedAt: new Date(run.endedAt).toISOString(),
    durationSeconds: Math.round((run.endedAt - run.startedAt) / 1000),
    status: run.status,
    error: run.error,
    failedAtStep: run.failedAtStep,
    files: run.downloadedFiles.map(absolutize),
  };
}

function summarizeScript(s: RawScript) {
  return {
    name: s.name,
    targetUrl: s.targetUrl,
    stepCount: s.steps.length,
    schedule: s.schedule.timeOfDay || null,
    archiveFolder: `~/Downloads/webxport/${s.archive.folderName}/`,
    params: (s.apiParams ?? []).map((p) => ({
      name: p.name,
      type: p.type,
      default: p.default,
      sample: p.sample,
    })),
    latestRun: s.runs[0] ? summarizeRun(s.runs[0]) : null,
  };
}

export async function handleTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'list_scripts': {
      const scripts = (await bridge.call('list_scripts', {})) as RawScript[];
      return scripts.map(summarizeScript);
    }
    case 'run_script': {
      const scriptName = args.name as string;
      const wait = (args.waitForResult as boolean | undefined) ?? true;
      const userParams = (args.params as Record<string, string> | undefined) ?? {};
      const timeoutMs = wait ? 5 * 60_000 + 30_000 : 5_000;
      const result = (await bridge.call(
        'run_script',
        { name: scriptName, waitForResult: wait, params: userParams },
        timeoutMs
      )) as { status: string; error?: string; failedAtStep?: number; downloadedFiles?: string[] } | { started: true };

      if ('started' in result) return { started: true };

      return {
        status: result.status,
        error: result.error,
        failedAtStep: result.failedAtStep,
        files: (result.downloadedFiles ?? []).map(absolutize),
      };
    }
    case 'get_runs': {
      const scriptName = args.name as string | undefined;
      const data = (await bridge.call('get_runs', { name: scriptName })) as
        | { name: string; runs: RawRun[] }[]
        | { runs: RawRun[] };
      if (Array.isArray(data)) {
        return data.map((entry) => ({
          name: entry.name,
          runs: entry.runs.map(summarizeRun),
        }));
      }
      return data.runs.map(summarizeRun);
    }
    case 'get_run_status': {
      return await bridge.call('get_run_status', {});
    }
    case 'update_script_params': {
      const scriptName = args.name as string;
      const paramOverrides = (args.params as Record<string, string> | undefined) ?? {};
      return await bridge.call('update_script_params', { name: scriptName, params: paramOverrides });
    }
    case 'get_recent_logs': {
      const limit = (args.limit as number | undefined) ?? 200;
      const levels = args.levels as string[] | undefined;
      return await bridge.call('get_recent_logs', { limit, levels });
    }
    case 'set_schedule': {
      const scriptName = args.name as string;
      const rawTime = args.timeOfDay as string | null | undefined;
      return await bridge.call('set_schedule', { name: scriptName, timeOfDay: rawTime ?? null });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
