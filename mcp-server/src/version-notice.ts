// 旧扩展版本提醒。
//
// 为什么在 mcp-server 里做:生产诊断显示六成报错来自没升级的旧扩展
// (0.3.23 / 0.3.39 / 0.3.40 / 0.3.44),而这些 bug 全修好了。扩展自己的
// 「有新版」提示只挂在 popup 横幅上,可失败大户恰恰是定时/MCP 用户——他们
// 从不开 popup。任何写在扩展里的新提示同样救不了已经装了旧版的人。
//
// mcp-server 是独立发版的(npm 包),用户拿新版很容易(npx 就是最新)。
// 所以让【新版 mcp-server】识别【旧版扩展】,把提醒写进 AI agent 看得见的
// 地方——agent 会念给用户听,而且正好是用户在干活、在意的时刻。
//
// 关键前提(已核实):扩展的 `webxport-client-hello` 从 v0.3.1 起就带
// `version: chrome.runtime.getManifest().version`,ws-bridge 一直收着存在
// ExtensionConn.version 里,只是从没往外露过。所以【不需要任何扩展侧改动】,
// 旧版扩展天然就会把自己的版本号报上来。

/** 最新版信息来源。别 hardcode 版本号——发版只改服务器上这个 JSON。 */
const VERSION_URL = 'https://webxport.cn/extension-version.json';
const FETCH_TIMEOUT_MS = 5_000;
/** 成功结果缓存多久。MCP session 通常比这短,实际等于「每进程拉一次」。 */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** 拉失败后多久才允许再试——别让每次工具调用都去戳网络。 */
const FAILURE_TTL_MS = 10 * 60 * 1000;

/** 这个版本及更早 = 已知会静默丢数据(定时任务撞车被悄悄丢弃等),语气加重。 */
const SILENT_DATA_LOSS_THROUGH = '0.3.44';
/** 严重级在「本次调用失败」时最多重复几次,防止 agent 疯狂重试把上下文刷爆。 */
const MAX_SEVERE_REPEATS = 3;

export interface LatestInfo {
  latest: string;
  downloadUrl: string | null;
}

export type Staleness = 'severe' | 'mild' | 'current' | 'unknown';

/** `MAJOR.MINOR.PATCH` 比较。a>b → 正,a<b → 负,相等 → 0。
 *  跟扩展端 update-check.ts 的 semverGt 同语义。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const av = pa[i] ?? 0;
    const bv = pb[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/** 只认严格的三段数字版本号。扩展没报版本时会是 '?',要认出来当 unknown。 */
export function isParseableVersion(v: unknown): v is string {
  return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
}

export function classifyStaleness(current: string | null, latest: string): Staleness {
  if (current === null) return 'unknown';
  if (compareVersions(current, latest) >= 0) return 'current';
  if (compareVersions(current, SILENT_DATA_LOSS_THROUGH) <= 0) return 'severe';
  return 'mild';
}

function updateSteps(downloadUrl: string | null): string {
  const url = downloadUrl ?? 'https://webxport.cn';
  return [
    `1. 下载 ${url} 并解压`,
    '2. 打开 chrome://extensions，移除旧的 webXport',
    '3. 点「加载已解压的扩展程序」，选中刚解压出来的文件夹',
  ].join('\n');
}

/** 提醒正文。纯函数,方便单测逐句断言。 */
export function renderNotice(
  kind: Exclude<Staleness, 'current'>,
  current: string | null,
  info: LatestInfo
): string {
  if (kind === 'severe') {
    return [
      '⚠️ webXport 扩展版本过旧（请把这段告诉用户）',
      '',
      `用户的 webXport 扩展是 ${current}，最新版是 ${info.latest}。`,
      `${SILENT_DATA_LOSS_THROUGH} 及更早的版本有【已知会静默丢数据】的问题——定时任务撞在同一时刻会被悄悄丢弃、导出结果不完整而且不报错。这些问题在新版都已修复。`,
      '如果这次调用失败了，或者用户抱怨定时任务「没跑」「数据不全」，先让他更新扩展再排查，大概率就是版本问题。',
      '',
      '更新方法（手动安装，约 1 分钟）：',
      updateSteps(info.downloadUrl),
    ].join('\n');
  }
  if (kind === 'mild') {
    return [
      `提示：用户的 webXport 扩展是 ${current}，最新版是 ${info.latest}。不影响当前使用，方便的时候提一句让他更新即可。`,
      `更新方法：下载 ${info.downloadUrl ?? 'https://webxport.cn'} 解压 → chrome://extensions 移除旧版 → 「加载已解压的扩展程序」选新文件夹。`,
    ].join('\n');
  }
  // unknown：扩展没报出版本号（理论上 0.3.1 起都会报，留个兜底）
  return [
    `提示：无法确认用户的 webXport 扩展版本，可能是个很旧的版本。最新版是 ${info.latest}。`,
    '如果调用反复失败，先让用户确认扩展已经是最新版再排查。',
    `更新方法：下载 ${info.downloadUrl ?? 'https://webxport.cn'} 解压 → chrome://extensions 移除旧版 → 「加载已解压的扩展程序」选新文件夹。`,
  ].join('\n');
}

// ---- 最新版号拉取(带缓存,永不抛错) ----

let cached: { value: LatestInfo | null; expiresAt: number } | null = null;
let inFlight: Promise<LatestInfo | null> | null = null;

/** 拉 extension-version.json。失败一律返回 null(降级成不提醒),绝不抛错——
 *  用户断网 / 服务器抽风不能影响正常的工具调用。 */
export async function fetchLatestInfo(): Promise<LatestInfo | null> {
  const now = Date.now();
  if (cached && now < cached.expiresAt) return cached.value;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const res = await fetch(VERSION_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { latest?: unknown; downloadUrl?: unknown };
      if (!isParseableVersion(data.latest)) throw new Error(`bad latest: ${String(data.latest)}`);
      const value: LatestInfo = {
        latest: data.latest,
        downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : null,
      };
      cached = { value, expiresAt: Date.now() + CACHE_TTL_MS };
      return value;
    } catch (e) {
      process.stderr.write(`[webxport-mcp] version check failed: ${(e as Error).message}\n`);
      cached = { value: null, expiresAt: Date.now() + FAILURE_TTL_MS };
      return null;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

// ---- 每个 session 的提醒节流 ----

let notifiedOnce = false;
let severeRepeats = 0;

/** 测试用:清掉进程级缓存与节流状态。 */
export function resetNoticeStateForTest(): void {
  cached = null;
  inFlight = null;
  notifiedOnce = false;
  severeRepeats = 0;
}

/**
 * 该不该在这次工具调用的返回里附一条版本提醒。
 *
 * 节流策略(刻意不每次都刷):
 *   - 每个 MCP session 主动提醒一次(第一次工具调用时),不管成功失败。
 *   - 严重级(≤0.3.44)额外在【本次调用失败】时再提——那正是用户在意、
 *     agent 也最该说出口的时刻;上限 MAX_SEVERE_REPEATS 次,防重试刷屏。
 *   - 轻微落后只提一次,不跟失败挂钩。
 *
 * @param versions 当前所有已连接扩展报上来的版本号。多 Chrome 时取【最旧】那个
 *                 ——出问题的就是它。
 */
export async function maybeBuildNotice(opts: {
  versions: string[];
  failed: boolean;
}): Promise<string | null> {
  // 一个扩展都没连上:那是「没连接」问题,不是版本问题,别添乱。
  if (opts.versions.length === 0) return null;

  const info = await fetchLatestInfo();
  if (!info) return null; // 拿不到最新版号 → 静默降级

  const parseable = opts.versions.filter(isParseableVersion);
  const current =
    parseable.length > 0
      ? parseable.reduce((oldest, v) => (compareVersions(v, oldest) < 0 ? v : oldest))
      : null;

  const kind = classifyStaleness(current, info.latest);
  if (kind === 'current') return null;

  if (!notifiedOnce) {
    notifiedOnce = true;
    if (kind === 'severe') severeRepeats = 1;
    return renderNotice(kind, current, info);
  }
  if (kind === 'severe' && opts.failed && severeRepeats < MAX_SEVERE_REPEATS) {
    severeRepeats++;
    return renderNotice(kind, current, info);
  }
  return null;
}
