import type { Script, RunResult, CapturedRequest } from '../shared/types';
import { reportSuccessfulRun, reportFailedRun, reportSuccessRunForResolution, reportNewPlatformCandidate, readSettings, pingUsageEvent } from './platform-report';
import { isApiVerifiedHost, willRunApi } from '../shared/api-verified-hosts';
import type { ContentToBackground, RunState } from '../shared/messages';
import { recordRunResult } from './storage';
import { deliverToFrame, resolveFrameId } from './inject';
import { replayApiChain } from './api-replay';
import { applyValuesToChains, resolveValues, detectStaleExport, detectStaleDelivery, isJdDownloadCenterChain, isJztReportChain, isSycmFetchDataChain, downloadCenterUrlFromSteps, pickReportDate } from './api-params';
import { rowsToCsv, cleanTable } from '../shared/table-extract';
import { hasRequestBoundSignHeaders } from '../shared/signing';
import { isSycmAutoUpdateLocked } from '../shared/date-mode';
import { detectLoginExpiry } from '../shared/login-expiry';
import { detectFrozenDownloadUrl } from '../shared/frozen-url';
import { createBackgroundTab, closeBackgroundWindowIfOwned } from './background-tab';
import { getUpdateState } from './update-check';
import { waitForDownloadValidation, emptyDownloadFailure } from './downloads';
import { isTolerableTrailingFailure, initialDrainMs, DRAIN_INITIAL_DEFAULT_MS } from '../shared/replay-tolerance';
import { RunQueue } from './run-queue';
import { unzipSync } from 'fflate';

/** If bytes are a single-file ZIP, return that inner file. Otherwise null.
 *  Lets us turn 万相台 / similar platforms' zip-wrapped reports back into a plain xlsx. */
function tryExtractSingleFileZip(bytes: Uint8Array): { bytes: Uint8Array; filename: string } | null {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return null;
  }
  try {
    const entries = unzipSync(bytes);
    const names = Object.keys(entries).filter(n => !n.endsWith('/'));
    if (names.length !== 1) return null;
    return { bytes: entries[names[0]], filename: names[0] };
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.slice(i, i + chunk)));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

interface ActiveSession {
  scriptId: string;
  script: Script;
  tabId: number;
  startedAt: number;
  downloadedFiles: string[];
  lastDoneStepIndex: number;
  drainEndsAt: number | null;
  drainTimer: ReturnType<typeof setTimeout> | null;
  resolve: (r: RunResult) => void;
  /** 'click' = 传统 content-script 重放; 'api' = chrome.scripting fetch 重放 */
  mode: 'click' | 'api';
  /** Per-chain filename overrides (e.g. after unzip). Indexed by chain position. */
  apiFilenameOverrides: string[];
  /** 平台**自己给的**下载文件名（Chrome 从 Content-Disposition 拿到、被我们改名前的
   *  那个），与 downloadedFiles 同序。这是「拉到旧数据」检测唯一有效的证据源
   *  —— 请求 URL 和录制文件名都证明不了这次真拿到了什么。 */
  deliveredNames?: string[];
  /** chrome.downloads 的 id，与 downloadedFiles 同序（拿不到时 -1）。
   *  click 路径跑完按它回查「文件是不是 0 字节」——那条路没有 chain、没有期望格式，
   *  只做这一项检查。 */
  downloadIds?: number[];
  /** AI 传的（或 default 解析后的）日期值——下载 archive 时用这些做文件名
   *  日期标签，比 todayLocal() 更准（拉历史数据时归档名应该是数据日期）。 */
  resolvedParamValues?: Record<string, string>;
}

const RUN_TIMEOUT_MS = 5 * 60_000;
/** click 路径跑完回查「文件是不是 0 字节」的等待上限。走到这里下载基本都完成了
 *  （drain 窗口在最后一个文件之后还等了 3s），给点余量就够；等超时也**不判失败**，
 *  只是这次不做这项检查。 */
const CLICK_EMPTY_CHECK_TIMEOUT_MS = 15_000;
const TAB_LOAD_TIMEOUT_MS = 30_000;
// After replay/complete, keep active session alive for trailing async downloads
// (e.g. Xiaohongshu/Taobao back-end "submit task → poll → COS download" pattern).
// Resets every time noteDownload fires so a chain of files all get archived.
// 初始窗口现在平台化（慢异步导出平台 180s）——见 shared/replay-tolerance.ts initialDrainMs。
const DRAIN_AFTER_DOWNLOAD_MS = 3_000;

let active: ActiveSession | null = null;
/** 串行运行队列（取代原来的裸 `isRunning` 布尔锁）。撞上正在跑的就排队，
 *  前一个结束自动接着跑——chrome.alarms 同刻放出多个 alarm 时不再丢任务。
 *  锁的粒度是整个 runScript（不只 runScriptInner），因为收尾还要读 lastRunTabId。 */
const runQueue = new RunQueue();
/** 上一次跑用的 tabId——finally 里在 active 置空前存下，供包装器查「失败时 tab 停在哪」
 *  （登录过期识别要看 tab 是否跳到了登录页）。每次 run 开头重置，避免跨 run 串。 */
let lastRunTabId: number | null = null;
/** 「已经从队列拿到位置、但 active 还没建起来」这段的占位（openOrFocusTab +
 *  waitForTabComplete，慢站最长 30s）。以前这段 getRunState() 报 running:false ——
 *  横幅消失、排队数一起被藏，用户在这窗口点运行还不弹 confirm、直接静默排队。
 *  有了它，状态从拿到队列位置那一刻就可见。 */
let starting: { scriptId: string; scriptName: string; totalSteps: number; startedAt: number } | null = null;
/** 本 SW 生命周期内最近一次跑完的结果——get_run_status 在「没在跑」时带上它，
 *  waitForResult=false 轮询的 AI 一收到 running:false 就能拿到真实文件落点，
 *  不用再翻 get_runs。SW 睡了就没了（历史仍在 get_runs / 运行历史）。 */
let lastFinished: { scriptName: string; result: RunResult } | null = null;

export function getActiveSession(): ActiveSession | null {
  return active;
}

/** run 收尾时按 download id 从 chrome.downloads 查回**真实绝对路径**，盖到结果上。
 *  downloadedFiles 只是我们建议的相对路径；用户改过 Chrome「下载内容位置」或扩展
 *  的下载子目录后，MCP 侧拿 ~/Downloads 猜绝对路径必然猜错——AI 找文件只该认这个。
 *  查不到（老 Chrome / 记录被清）就原样返回，绝不因为它把 run 结果搞挂。 */
async function stampDownloadedPaths(result: RunResult): Promise<RunResult> {
  const ids = (active?.downloadIds ?? []).filter((id) => id >= 0);
  if (ids.length === 0 || result.downloadedFiles.length === 0) return result;
  const paths: string[] = [];
  for (const id of ids) {
    try {
      const items = await chrome.downloads.search({ id });
      const f = items[0]?.filename;
      if (f) paths.push(f);
    } catch { /* 单条查不到就少一条 */ }
  }
  return paths.length > 0 ? { ...result, downloadedPaths: paths } : result;
}

export function getRunState(): RunState {
  if (!active) {
    // 没在跑也没在起步：捎上本 SW 周期内最近一次跑完的结果（lastRun 里有
    // downloadedPaths 真实绝对路径），MCP get_run_status 轮询的 AI 直接拿文件。
    if (!starting && lastFinished) {
      const r = lastFinished.result;
      return {
        running: false,
        lastRun: {
          scriptName: lastFinished.scriptName,
          status: r.status,
          endedAt: r.endedAt,
          error: r.error,
          downloadedFiles: r.downloadedFiles,
          downloadedPaths: r.downloadedPaths,
          mode: r.mode,
        },
      };
    }
    // 队列位置已经拿到、tab 还在打开 —— 报「正在打开页面」而不是「没在跑」。
    if (!starting) return { running: false };
    return {
      running: true,
      scriptId: starting.scriptId,
      scriptName: starting.scriptName,
      doneSteps: 0,
      totalSteps: starting.totalSteps,
      phase: 'starting',
      startedAt: starting.startedAt,
      downloadedFiles: 0,
      queued: runQueue.waiting,
    };
  }
  return {
    running: true,
    scriptId: active.scriptId,
    scriptName: active.script.name,
    doneSteps: active.lastDoneStepIndex + 1,
    totalSteps: active.script.steps.length,
    phase: active.drainEndsAt !== null ? 'draining' : 'replay',
    startedAt: active.startedAt,
    downloadedFiles: active.downloadedFiles.length,
    queued: runQueue.waiting,
  };
}

export async function abortRun(): Promise<void> {
  if (!active) return;
  const tabId = active.tabId;
  const mode = active.mode;
  console.log('[webxport] abort requested for run on tab', tabId, 'mode=', mode);
  cancelDrain();
  try {
    if (mode === 'api') {
      // API 模式：在 isolated world 设置 abort 标志，inTabReplay 的 poll loop 会检测到
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          (window as unknown as { __webxport_api_abort?: boolean }).__webxport_api_abort = true;
        },
      });
    } else {
      // Click 模式：派事件给页面，replayer 监听 __webxport_abort_replay__
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => document.dispatchEvent(new CustomEvent('__webxport_abort_replay__')),
      });
    }
  } catch (e) {
    console.log('[webxport] could not notify content of abort:', (e as Error).message);
  }
  finish({
    startedAt: active.startedAt,
    endedAt: Date.now(),
    status: 'aborted',
    error: '用户中止',
    downloadedFiles: [...active.downloadedFiles],
  });
}

export function getActiveReplayForTab(tabId: number): { script: Script; fromIndex: number } | null {
  if (!active || active.tabId !== tabId) return null;
  // API 模式不要让 content script 自动接管——它会在跨导航 resume 时点起 click replay
  if (active.mode === 'api') return null;
  return {
    script: active.script,
    fromIndex: active.lastDoneStepIndex + 1,
  };
}

export function noteDownload(filename: string, deliveredName?: string, downloadId?: number): void {
  if (!active) return;
  active.downloadedFiles.push(filename);
  (active.deliveredNames ??= []).push(deliveredName ?? '');
  (active.downloadIds ??= []).push(downloadId ?? -1);
  if (active.drainEndsAt !== null) {
    active.drainEndsAt = Date.now() + DRAIN_AFTER_DOWNLOAD_MS;
  }
}

export async function runScript(
  script: Script,
  userParams: Record<string, string> = {}
): Promise<RunResult> {
  // 排队（撞上正在跑的就等，前一个结束自动接着跑）。acquire 只在「已经出事了」时抛：
  // 队列满 / 等待超时。这两种绝不能再静默消失——落进运行历史 + 上报服务器，
  // 用户在 popup「上次失败」、MCP get_runs 都看得见。
  let release: () => void;
  try {
    release = await runQueue.acquire();
  } catch (e) {
    const queuedAt = Date.now();
    const result: RunResult = {
      startedAt: queuedAt,
      endedAt: queuedAt,
      status: 'failed',
      error: (e as Error).message,
      downloadedFiles: [],
    };
    const reported = await reportFailedRun(script, result).catch(() => false);
    const stamped = { ...result, reported };
    await recordRunResult(script.id, stamped);
    lastFinished = { scriptName: script.name, result: stamped };
    return stamped;
  }
  // 拿到位置就立刻挂占位：从这一刻起 getRunState() 就报「在跑」，不再有那段
  // tab 加载期的隐身窗口。runScriptInner 建起 active 后由 active 接管显示，
  // 它的 finally 会把占位摘掉（这里的 finally 只兜住还没进到 inner 的异常路径）。
  starting = { scriptId: script.id, scriptName: script.name, totalSteps: script.steps.length, startedAt: Date.now() };
  try {
    const result = await runScriptWithoutQueue(script, userParams);
    lastFinished = { scriptName: script.name, result };
    return result;
  } finally {
    starting = null;
    release();
  }
}

async function runScriptWithoutQueue(
  script: Script,
  userParams: Record<string, string> = {}
): Promise<RunResult> {
  let result = await runScriptInner(script, userParams);
  // 激活漏斗 ③④：成功=啊哈时刻，failed=录了存了却跑不通。aborted（用户主动取消）不算漏点，不打。
  // mode（api/click）随成功埋点上报——服务器据此自动算"哪些平台 API 真跑通过"（见
  // replay-routing-plan ②：14 天内 ≥2 用户 API 成功 → 该平台默认 API）。
  if (result.status === 'success') void pingUsageEvent('export_success', script.targetUrl, result.mode);
  else if (result.status === 'failed') {
    void pingUsageEvent('export_fail', script.targetUrl, result.mode);
    // 登录过期识别：阿里系登录掉了时原始报错是「submit HTTP 403 / 超时未找到元素」这种天书，
    // 用户会误以为是 bug（这次 alimama 就是）。看 tab 是否停在登录页 + 错误串里的「未登录」
    // 信号，命中就在报错**前面**加人话（原始报错保留在后——诊断库回查 + 站侧分类器认签名
    // 都靠原始串）。红线：只识别+提示，绝不替用户登录。
    let tabUrl: string | undefined;
    if (lastRunTabId != null) {
      try { tabUrl = (await chrome.tabs.get(lastRunTabId)).url ?? undefined; } catch { /* tab 已关，无所谓 */ }
    }
    const friendly = detectLoginExpiry(result.error ?? '', tabUrl, script.targetUrl);
    if (friendly) result = { ...result, error: friendly };
    else {
      // 死地址识别（登录判定优先，所以挂在 else 里）：无 submit 的链重放时会重发录制当天
      // 那个一次性签名下载地址，过期后服务器直接拒——用户看到的是「过会儿重试」，可重试
      // 一万次都不会好，唯一出路是重录。同样人话在前、原始报错保留在后。
      const frozen = detectFrozenDownloadUrl(script, result.error ?? '');
      if (frozen) result = { ...result, error: frozen };
    }
    // 有新版就在失败报错末尾捎一句：失败大户是定时/MCP 用户，从不开 popup、
    // 永远看不到「有新版」横幅（2026-07 实证：alimama 26 条报错全来自旧版，
    // 0.3.46 的修复发了 4 天没一个人装上）。让更新通知走用户真会看的通道
    // （MCP 返回 / 运行历史），而不是只挂在 popup 里等人来看。
    try {
      const upd = await getUpdateState();
      if (upd?.hasUpdate) {
        result = {
          ...result,
          error: `${result.error ?? ''}\n【提示】你的插件版本 ${upd.current} 已过时，最新版 ${upd.latest} 可能已修复此类问题——点开 webXport 插件按「更新」横幅升级后再试。`,
        };
      }
    } catch { /* 更新状态拿不到就算了，不影响原报错 */ }
  }
  // 新平台适配 funnel（ADR-006）：非白名单平台无论成败都上报一份候选诊断，喂作者
  // 适配新平台。函数内部按 domain 去重 + 受 reportFailures 旋钮管。
  if (!isApiVerifiedHost(script.targetUrl)) void reportNewPlatformCandidate(script);
  // 「No current window」兜底窗口收尾：只剩本次 run 的 tab 就关掉，不留幽灵最小化窗。
  // 必须放在登录过期识别（要读 tab 的 URL）之后。
  await closeBackgroundWindowIfOwned(lastRunTabId);
  return result;
}

/** 这次 run 要不要走 API replay（ADR-006 平台感知默认）。
 *  逻辑搬到 shared/api-verified-hosts.ts `willRunApi`——background 和 popup 共用一个
 *  来源，避免漂移（popup 用它门控日期编辑器：只在"会走 API"时显示参数/可调）。 */
function shouldTryApi(script: Script, apiReplayEnabled: boolean): boolean {
  return willRunApi(script, apiReplayEnabled);
}

async function runScriptInner(
  script: Script,
  userParams: Record<string, string> = {}
): Promise<RunResult> {
  // 互斥不在这一层：runScript 已经拿到 runQueue 的位置才会走到这里（串行保证 + 排队不丢）。
  lastRunTabId = null; // 每次 run 重置，避免拿到上次 run 的 tab
  const startedAt = Date.now();
  console.log(
    '[webxport] runScript start:', script.name,
    'targetUrl:', script.targetUrl,
    'steps:', script.steps.length,
    'apiChains:', script.apiChains?.length ?? 0,
    'apiParams:', script.apiParams?.length ?? 0,
    'userParams:', Object.keys(userParams).length ? userParams : '(none)'
  );

  try {
    let result: RunResult;
    const knownParams = new Set((script.apiParams ?? []).map(p => p.name));
    const unknownParams = Object.keys(userParams).filter(name => !knownParams.has(name));
    if (unknownParams.length > 0) {
      throw new Error(`这条脚本不支持日期参数：${unknownParams.join('、')}。已停止导出，未使用默认日期。`);
    }

    // 天猫自动更新模式拦截——必须在 API / click 任何重放之前，否则 API 拦了会 fallback 到
    // click，click 把 UI 又跑一遍（自动更新→昨天）绕过拦截、给出名字对数据错的假成功文件。
    // 这种报表平台永远导「昨天」、无视传入日期：默认（拉昨天）放行；传了非默认日期直接报错让重录。
    // 用「默认解析 vs 实际解析」对比，避免自己算 yesterday 踩时区坑。
    if (isSycmAutoUpdateLocked(script)) {
      const apiParams = script.apiParams ?? [];
      const reqDate = pickReportDate(resolveValues(apiParams, userParams));
      const defDate = pickReportDate(resolveValues(apiParams, {}));
      if (reqDate && defDate && reqDate !== defDate) {
        console.warn('[webxport] sycm 自动更新模式，拒绝非默认日期请求', reqDate, '≠ 默认', defDate);
        return {
          startedAt,
          endedAt: Date.now(),
          status: 'failed',
          error: `天猫这条脚本是用「昨天」按钮录的（自动更新模式）——平台只会导「昨天」的数据、无视你指定的 ${reqDate}。要按指定日期导出，请在生意参谋里改用「固定日期」重新录一条。`,
          downloadedFiles: [],
        };
      }
    }

    // If every chain's final URL is a blob: (typical of 微信小店-style platforms
    // where xlsx is assembled client-side from JSON), the recorded URL is a
    // dead memory-scoped reference. API replay would just fetch into ERR_FAILED.
    // Route directly to click replay — let the page do its own export.
    const allBlobFinals = script.apiChains?.length
      ? script.apiChains.every(c => c.final?.url?.startsWith('blob:'))
      : false;

    // 是否走 API replay：平台感知默认（见 ADR-006 / shouldTryApi）——已验证平台或
    // 有 API 成功史或用户显式选 api 才走 API，新平台默认 click（第一次就成、建信任）。
    // 全局 apiReplayEnabled 是总闸：关掉 = 一律 click。
    const tryApi = shouldTryApi(script, (await readSettings()).apiReplayEnabled);
    const requestedParams = Object.keys(userParams).length > 0;
    const lockedToYesterday = isSycmAutoUpdateLocked(script);
    if (requestedParams && !lockedToYesterday &&
        (!tryApi || allBlobFinals || !script.apiChains?.length)) {
      throw new Error('这条脚本当前只能按录制步骤点击，无法应用你指定的日期参数。已停止导出，未改用页面默认日期。');
    }

    // 京准通(jzt)异步导出专用流——必须在 runApiReplay 之前：标准 API replay 的 openOrFocusTab
    // 会 reload jzt 那个 hash-route SPA，30s 不触发 complete → 还没 submit 就超时。
    // 专用流复用已打开的 tab、不 reload。
    const jztIdx = script.apiChains?.findIndex(isJztReportChain) ?? -1;
    if (jztIdx >= 0 && tryApi) {
      result = requireDownloadedFile(await runJztReport(script, jztIdx, startedAt, userParams));
      const tagged = await stampDownloadedPaths({ ...result, mode: 'api' as const });
      await recordRunResult(script.id, tagged);
      if (result.status === 'success') reportSuccessfulRun(script.targetUrl).catch(() => {});
      return tagged;
    }

    if (script.apiChains && script.apiChains.length > 0 && !allBlobFinals && tryApi) {
      result = requireDownloadedFile(await runApiReplay(script, startedAt, userParams));
      console.log('[webxport] API replay done:', result.status, result.error ?? '', 'files:', result.downloadedFiles.length);
      if (result.status === 'success') {
        result = await stampDownloadedPaths({ ...result, mode: 'api' });
        await recordRunResult(script.id, result);
        reportSuccessfulRun(script.targetUrl).catch(() => { /* never throw from telemetry */ });
        return result;
      }

      // 安全分流：只有「常规 API replay 跑出了旧数据（Phase 1 判 stale）」且这条链是
      // 京东下载中心模式时，才回退到京东专用流。这样**完全不碰任何现在能跑的脚本**——
      // 跑成功的（jd-shop 等）在上面就 return 了，根本到不了这里。
      const jdIdx = script.apiChains.findIndex(isJdDownloadCenterChain);
      if (jdIdx >= 0 && /拉到旧数据/.test(result.error ?? '')) {
        console.log('[webxport] API replay 判 stale → 京东下载中心专用流');
        const jd = requireDownloadedFile(await runJdDownloadCenter(script, jdIdx, startedAt, userParams));
        if (jd.status === 'success') {
          const ok = await stampDownloadedPaths({ ...jd, mode: 'api' as const });
          await recordRunResult(script.id, ok);
          reportSuccessfulRun(script.targetUrl).catch(() => {});
          return ok;
        }
        result = { ...result, error: `${result.error}；京东下载中心专用流也未成：${jd.error ?? '(无详情)'}` };
      }

      // API replay 失败——能 fallback 到 click replay 吗？平台反爬硬（alimama
      // 这种）或 chain 检测过时时，click replay 通常还能跑通。条件：
      //   - script 有 steps（录制时的点击序列），不然 doRun 跑不起来
      //   - 失败原因不是用户主动 abort
      const needsDateParams = requestedParams || (script.apiParams?.length ?? 0) > 0;
      if (result.status !== 'aborted' && needsDateParams && !lockedToYesterday) {
        // 点击重放不会应用 API 的日期参数，不能用另一日期范围的文件冒充成功。
        result = {
          ...result,
          mode: 'api',
          error: `未能按请求的日期导出，已停止，未改用页面默认日期。原始错误：${result.error ?? 'API 导出未完成'}`,
        };
      } else if (script.steps && script.steps.length > 0 && result.status !== 'aborted') {
        console.log('[webxport] API replay failed → fallback to click replay');
        const apiError = result.error;
        result = requireDownloadedFile(await doRun(script, startedAt));
        // 标记 mode = click_fallback——前端 / MCP 据此判定 AI 传日期实际没生效
        result = { ...result, mode: 'click_fallback' };
        // click 也失败 → 报 API replay 的诊断（更具体），把 click 错误附在后面
        if (result.status !== 'success' && apiError) {
          result = { ...result, error: `API replay: ${apiError}; click fallback: ${result.error ?? '(无详情)'}` };
        }
      } else {
        // 没能 fallback，整次 run 视为 API 模式失败
        result = { ...result, mode: 'api' };
      }
      if (result.status !== 'success') {
        // 拿真实上报结果(同 click 分支)：这条路也有「1 小时内同样的失败不重复上报」那道闸，
        // 被去重挡掉却对用户说「诊断已发回作者」，跟 click 那个谎是同一个，只是换了条路。
        // 异常一律按「没发出去」算（catch(() => false)），宁可少说一句也别说假的。
        result = { ...result, reported: await reportFailedRun(script, result).catch(() => false) };
      }
      result = await stampDownloadedPaths(result);
      await recordRunResult(script.id, result);
      if (result.status === 'success') {
        reportSuccessfulRun(script.targetUrl).catch(() => { /* never throw from telemetry */ });
        reportSuccessRunForResolution(script.targetUrl).catch(() => { /* never throw from telemetry */ });
      }
      return result;
    }

    // Click replay。**不是**「v0.2 之前录的老脚本」的遗留路径（旧注释这么写，害它看着
    // 像没人走的死路，下面两个洞才一直没人发现）：`shouldTryApi` 为 false 的全落这条——
    // 未验证平台、用户显式选 click、全局关掉 API replay，都在这儿跑。
    result = requireDownloadedFile(await doRun(script, startedAt));
    result = { ...result, mode: 'click' };
    // 下载内容校验挂到 click 路径（0.3.52 之前 waitForDownloadValidation 只有 API /
    // 京东下载中心 / 京准通三个调用点，click 一个都没有，而未适配平台的用户全走这条；
    // 它判成功的唯一依据是「过程中抓到了至少一个文件」，空文件照样算成功）。
    // 🔴 **只做 0 字节这一项**：click 没有 chain、拿不到「期望是什么格式」，扩展名检查
    // 在这儿只能靠猜 —— 宁可漏判不可误判。且要**所有文件都是空的**才判失败。
    if (result.status === 'success') {
      const all = active?.downloadIds ?? [];
      const ids = all.filter(id => id >= 0);
      if (ids.length > 0) {
        const checks = await Promise.all(
          ids.map(id => waitForDownloadValidation(id, '', CLICK_EMPTY_CHECK_TIMEOUT_MS))
        );
        // 分母传**全部文件数**，不是「查得到 id 的那些」——有文件拿不到 id 就证不了
        // 「全都空」，emptyDownloadFailure 会整项跳过（不变量焊在那个函数里，有单测）。
        const emptyReason = emptyDownloadFailure(checks, all.length);
        if (emptyReason) {
          console.warn('[webxport] click 路径：下载的文件全是 0 字节 → 判失败');
          result = { ...result, status: 'failed', error: emptyReason };
        }
      }
    }
    console.log('[webxport] runScript done:', result.status, result.error ?? '', 'files:', result.downloadedFiles.length);
    if (result.status === 'failed') {
      // 这条分支以前根本不存在 —— click 失败在服务器上一片空白（2026-08-06 实证：
      // 1688 用户 17:33 那次 click 失败，生产库零上报，整个现场丢了）。
      // await 拿真实结果：reportFailedRun 里有「上报开关关了 / 1 小时内同样的失败已报过」
      // 两道闸，跳过了就不能对用户说「已发回作者」（那句假话是同一个洞的另一半）。
      // 它内部的 fetch 是 fire-and-forget，所以这个 await 只等本地 storage，不等网络。
      // aborted 不报：用户自己掐的不是 bug，跟上面 pingUsageEvent 的口径一致。
      const reported = await reportFailedRun(script, result).catch(() => false);
      result = { ...result, reported };
    }
    result = await stampDownloadedPaths(result);
    await recordRunResult(script.id, result);
    if (result.status === 'success') {
      reportSuccessfulRun(script.targetUrl).catch(() => { /* never throw from telemetry */ });
      reportSuccessRunForResolution(script.targetUrl).catch(() => { /* never throw from telemetry */ });
    }
    return result;
  } catch (e) {
    const result: RunResult = {
      startedAt,
      endedAt: Date.now(),
      status: 'failed',
      error: (e as Error).message,
      downloadedFiles: active ? [...active.downloadedFiles] : [],
    };
    // 之前这条路径（reload 超时 / tab 连不上等「重放还没开始就抛错」）只存本地、
    // 不上报——Carl 在服务器上完全看不到。补上报，堵住诊断盲区。
    const reported = await reportFailedRun(script, result).catch(() => false);
    const stamped = await stampDownloadedPaths({ ...result, reported });
    await recordRunResult(script.id, stamped);
    return stamped;
  } finally {
    if (active?.drainTimer !== null && active?.drainTimer !== undefined) {
      clearTimeout(active.drainTimer);
    }
    if (active?.tabId != null) lastRunTabId = active.tabId; // 置空前留下 tabId，供登录过期识别查 tab
    active = null;
    // 占位跟着 active 一起摘 —— 否则收尾那几十毫秒（登录过期识别 / 关兜底窗口）
    // 横幅会闪回「正在打开页面」。
    starting = null;
  }
}

function requireDownloadedFile(result: RunResult): RunResult {
  if (result.status !== 'success' || result.downloadedFiles.length > 0) return result;
  return {
    ...result,
    status: 'failed',
    error: '未下载到文件，不能确认导出完成。请先查看平台的下载任务是否已生成，避免重复提交。',
  };
}

/**
 * v0.2 API replay path. Skips click simulation entirely:
 * - resolve param defaults + user overrides → concrete date strings
 * - substitute into each chain's submit body
 * - open/focus target tab (so cookies are live)
 * - for each chain, run in ISOLATED-world fetch
 * - save returned blob via chrome.downloads.download (downloads.ts archives it)
 */
async function runApiReplay(
  script: Script,
  startedAt: number,
  userParams: Record<string, string>
): Promise<RunResult> {
  if (!script.apiChains?.length) throw new Error('runApiReplay called without apiChains');

  // Resolve params (defaults + user overrides → concrete formatted dates) and apply
  // to each chain's submit body before injection. This lets AI pass new dates
  // and lets daily scheduling roll "yesterday" forward each run.
  const apiParams = script.apiParams ?? [];
  const resolvedValues = resolveValues(apiParams, userParams);
  if (Object.keys(resolvedValues).length > 0) {
    console.log('[api-replay] resolved param values:', resolvedValues);
  }
  const chainsToReplay = applyValuesToChains(script.apiChains, apiParams, resolvedValues);
  // Diagnostic: show what URLs we're actually going to hit post-substitution.
  for (let i = 0; i < chainsToReplay.length; i++) {
    const beforeFinal = script.apiChains[i].final?.url;
    const afterFinal = chainsToReplay[i].final?.url;
    if (beforeFinal !== afterFinal) {
      console.log(`[api-replay] chain ${i + 1} final URL substituted:`);
      console.log('  before:', beforeFinal);
      console.log('  after :', afterFinal);
    } else if (afterFinal) {
      console.log(`[api-replay] chain ${i + 1} final URL unchanged:`, afterFinal);
    }
    const beforeSubmit = script.apiChains[i].submit?.url;
    const afterSubmit = chainsToReplay[i].submit?.url;
    if (beforeSubmit && beforeSubmit !== afterSubmit) {
      console.log(`[api-replay] chain ${i + 1} submit URL substituted:`);
      console.log('  before:', beforeSubmit);
      console.log('  after :', afterSubmit);
    }
  }

  // tolerant=true：重 SPA（BigSeller 等）reload 可能永不触发 complete。API replay 只
  // 需要 tab 已登录+cookies 就位，不需要 DOM 完全稳定，所以宽容等待即可，别硬等 complete。
  const tab = await openOrFocusTab(script.targetUrl, true);
  if (tab.id === undefined) throw new Error('no tab id');
  const tabId = tab.id;
  console.log('[api-replay] tab=', tabId, 'chains=', chainsToReplay.length);
  await waitForTabReadyTolerant(tabId);

  // For signed platforms (小红书 ad family etc.), recompute x-s/x-t for any
  // captured request that originally had those headers — covers both:
  //   - submit POSTs (千帆 / 聚光: signed by page-side _webmsxyw)
  //   - single-step final GETs (创作者中心: API endpoint that signs every fetch)
  for (let i = 0; i < chainsToReplay.length; i++) {
    const chain = chainsToReplay[i];
    for (const slot of ['submit', 'final'] as const) {
      const req = chain[slot];
      if (!req || !hasRequestBoundSignHeaders(req)) continue;
      const sig = await getXhsSignFromPage(tabId, req.url, req.bodyText ?? '');
      if (sig?.xs && sig?.xt) {
        injectXhsSignHeaders(req, sig);
        console.log('[api-replay] chain', i + 1, slot, 'sign refreshed via _webmsxyw');
      } else {
        console.warn('[api-replay] chain', i + 1, slot, 'wanted sign refresh but _webmsxyw unavailable');
      }
    }
  }

  // Set up active so downloads.ts archives correctly and getRunState reports it.
  active = {
    scriptId: script.id,
    script,
    tabId,
    startedAt,
    downloadedFiles: [],
    lastDoneStepIndex: -1,
    drainEndsAt: null,
    drainTimer: null,
    resolve: () => {
      // no-op; API replay doesn't use the click-replay completion machinery
    },
    mode: 'api',
    apiFilenameOverrides: [],
    resolvedParamValues: resolvedValues,
  };

  const errors: string[] = [];
  const pendingValidations: Promise<void>[] = [];
  /** 第 k 次排队的下载属于第几条 chain（用来把平台给的文件名对回 chain）。 */
  const queuedChainIdx: number[] = [];

  for (let i = 0; i < chainsToReplay.length; i++) {
    const chain = chainsToReplay[i];
    console.log('[api-replay] chain', i + 1, '/', chainsToReplay.length, ':', chain.downloadFilename);

    const result = await replayApiChain(tabId, chain);
    if (!result.ok || (!result.url && !result.base64)) {
      console.warn('[api-replay] chain', i + 1, 'failed:', result.error);
      errors.push('chain ' + (i + 1) + ': ' + (result.error ?? 'no url or base64'));
      continue;
    }

    let filename = result.suggestedFilename ?? 'export-' + Date.now() + '.xlsx';
    let base64 = result.base64;
    let urlForDownload = result.url;

    // Auto-extract single-file zips (e.g. 万相台's OSS-packaged xlsx)
    if (filename.toLowerCase().endsWith('.zip')) {
      try {
        let bytes: Uint8Array | null = null;
        if (base64) {
          bytes = base64ToBytes(base64);
        } else if (urlForDownload) {
          const r = await fetch(urlForDownload);
          if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
        }
        if (bytes) {
          const extracted = tryExtractSingleFileZip(bytes);
          if (extracted) {
            console.log('[api-replay] chain', i + 1, 'unwrapped zip → ', extracted.filename, extracted.bytes.length, 'bytes');
            base64 = bytesToBase64(extracted.bytes);
            urlForDownload = undefined;
            // Preserve the user's archive-folder filename prefix, swap extension to inner file's
            const innerExt = extracted.filename.includes('.') ? extracted.filename.split('.').pop() : 'xlsx';
            filename = filename.replace(/\.zip$/i, '.' + innerExt);
            // chrome.downloads ignores the filename param for data: URLs (gives generic "下载"),
            // and downloads.ts onDeterminingFilename can't read this local var — stash on session.
            if (active) active.apiFilenameOverrides[i] = filename;
          }
        }
      } catch (e) {
        console.warn('[api-replay] chain', i + 1, 'zip extraction failed, keeping original:', (e as Error).message);
      }
    }

    // 静默坑兜底：API replay 抓到「旧任务」时日期跟请求的不沾（京东 submit 不回
    // taskId、重放 poll 旧 taskId 的场景）。判定 stale → 当本 chain 失败，触发上层
    // fallback 到 click replay，并把失败上报服务器——不再静默存旧数据。
    // 天猫 sycm：文件名是生成时间戳、数据日期只在文件内 → stale 检测必然误报，跳过。
    //
    // 🔴 证据只用**产物那一侧**（2026-08-06 修）：这里唯一算数的是
    // `urlForDownload`，且**仅限多步链**——那条 URL 是平台在 poll 响应里给我们的
    // （它指向哪个任务的文件由平台决定）。以前还把 `filename`（= 录制时的
    // `chain.downloadFilename`）和单步链**我们自己替换出来的 URL** 一起喂进去，
    // 两样都不是证据：替换后的 URL 必然含请求日期 → 提前 return null（日期写在
    // URL 里的平台这道保护永久失效）；录制文件名带的是录制那天的日期 → 拿它判会
    // 每次换日期都误报。单步链在这一步没有任何产物侧证据，改到下载后用平台真给的
    // 文件名判（见下面 detectStaleDelivery）。
    const isMultiStepChain = !!chain.submit || chain.polls.length > 0;
    const stale = (isSycmFetchDataChain(chain) || !isMultiStepChain)
      ? null
      : detectStaleExport(resolvedValues, urlForDownload ?? '');
    if (stale) {
      console.warn('[api-replay] chain', i + 1, 'STALE: 文件日期', stale.found.join('/'), '≠ 请求', stale.requested.join('/'));
      // 两种 stale 成因，分流上报：
      //  A) 链里只有「下载」、没有 submit/poll（下载中心式异步导出录漏了「生成报表」
      //     那一步）→ 几乎必然是录制不完整，用户自助重录就好。打 [录制不完整] 标签，
      //     后台据此跟「真要修的」分开。
      //  B) 有 submit/poll 却还抓到旧任务 → 真·平台异步导出/反爬（京东商智那类），
      //     才是我们要去修的。
      const incompleteRecording = !chain.submit && chain.polls.length === 0;
      if (incompleteRecording) {
        errors.push(
          `chain ${i + 1} [日期不符] 这个平台的下载接口不按你指定的日期出数据（文件日期 ${stale.found.join('/')} ≠ 请求 ${stale.requested.join('/')}）。两种情况：① 若平台有「先生成报表、再下载」两步，把「生成」那步也录进去重录一次或许能解；② 像抖音罗盘这类日期选择器靠悬浮弹出的，按任意历史日期暂不支持——若你只要「每天昨天」，请录制时直接点页面上的「昨天 / 近 N 天」按钮 + 导出。`
        );
      } else {
        errors.push(`chain ${i + 1} 拉到旧数据：文件日期 ${stale.found.join('/')} ≠ 请求 ${stale.requested.join('/')}（平台异步导出/反爬，API 路抓到了旧任务）`);
      }
      continue;
    }

    const downloadUrl = base64
      ? 'data:application/octet-stream;base64,' + base64
      : urlForDownload!;
    try {
      const downloadId = await chrome.downloads.download({ url: downloadUrl, filename, conflictAction: 'uniquify' });
      // 下载按 chain 顺序排队，downloads.ts 的 onDeterminingFilename 也按到达顺序
      // 写 deliveredNames —— 记下顺序好在下面把「平台给的文件名」对回是哪条 chain。
      queuedChainIdx.push(i);
      console.log('[api-replay] chain', i + 1, 'queued download id=', downloadId, filename, result.base64 ? '(base64)' : '(url)');
      const expectedExt = extractExt(filename);
      const chainNo = i + 1;
      pendingValidations.push(
        waitForDownloadValidation(downloadId, expectedExt).then(v => {
          if (!v.ok) {
            console.warn('[api-replay] chain', chainNo, 'download validation failed:', v.reason);
            errors.push('chain ' + chainNo + ' 下载校验失败：' + v.reason);
          } else {
            console.log('[api-replay] chain', chainNo, 'download validated OK');
          }
        })
      );
    } catch (e) {
      console.warn('[api-replay] chain', i + 1, 'download failed:', (e as Error).message);
      errors.push('chain ' + (i + 1) + ' save: ' + (e as Error).message);
    }
  }

  // Block on every download actually completing + passing content validation —
  // chrome.downloads.download() resolves at queue time, not after the bytes
  // arrive. Without this wait, server-error responses (XML/HTML pages saved
  // as files) would be reported as "success" because we returned before the
  // bytes landed.
  await Promise.all(pendingValidations);

  // 「拉到旧数据」第二道（也是唯一证据可靠的一道）：拿**平台自己给的文件名**判。
  // 只有下载真的发生了才有这个证据，所以放在 validations 之后。天猫自定义取数那类
  // （文件名 = 生成时间戳）照旧跳过。判据本身宁可漏判不可误判，见 detectStaleDelivery。
  const delivered = active?.deliveredNames ?? [];
  for (let k = 0; k < delivered.length; k++) {
    const ci = queuedChainIdx[k];
    if (ci === undefined) continue;
    const chain = chainsToReplay[ci];
    if (!chain || isSycmFetchDataChain(chain)) continue;
    const stale = detectStaleDelivery(resolvedValues, delivered[k]);
    if (!stale) continue;
    console.warn('[api-replay] chain', ci + 1, 'STALE(delivered):', delivered[k], '≠ 请求', stale.requested.join('/'));
    const incompleteRecording = !chain.submit && chain.polls.length === 0;
    errors.push(
      incompleteRecording
        ? `chain ${ci + 1} [日期不符] 平台给回来的是 ${stale.found.join('/')} 的数据，不是你要的 ${stale.requested.join('/')}（文件名 ${delivered[k]}）。这个平台的下载接口没按指定日期出数据——若它有「先生成报表、再下载」两步，把「生成」那步也录进去重录一次或许能解。`
        : `chain ${ci + 1} 拉到旧数据：平台给的文件是 ${stale.found.join('/')} 的数据 ≠ 请求 ${stale.requested.join('/')}（文件名 ${delivered[k]}，平台异步导出/反爬，API 路抓到了旧任务）`
    );
  }

  return {
    startedAt,
    endedAt: Date.now(),
    status: errors.length === 0 ? 'success' : 'failed',
    error: errors.length > 0 ? errors.join('; ') : undefined,
    downloadedFiles: active ? [...active.downloadedFiles] : [],
  };
}

// ─── 京东商智下载中心专用流 ─────────────────────────────────────────────
// 京东离线导出是异步的：submit 建任务（不回 taskId）→ 任务进「下载中心」列表 →
// 在那个页面刷新等就绪 → 点下载。API 路死在反爬（getTaskList -407），多标签点击
// 重放也跟不过去。这里的解法：submit 建任务后，把当前标签**直接导航**到下载中心页
// （绕开新标签），让京东自己的页面调 getTaskList（它带签名）渲染列表，我们按「报表
// 日期」找到就绪那条、点它的下载按钮——所有签名请求都由京东页面自己发，反爬不沾。

/** 在下载中心页面 MAIN world 装钩子：包住页面的 fetch / XHR，截下「点下载时京东自己调
 *  getFileLink 拿到的签名下载 URL」存到 window.__wxDlUrl。
 *  为什么：合成点击没有用户手势，京东点下载后浏览器会拦掉那个无手势的下载；但 getFileLink
 *  这个请求是页面自己发的、带签名、能成——我们截下它返回的签名 URL，再用 chrome.downloads
 *  在后台下（后台下载不需要用户手势）。每次调用重置 __wxDlUrl，钩子只装一次。 */
function installJdDlCapture(): boolean {
  const w = window as unknown as { __wxDlInstalled?: boolean; __wxDlUrl?: string | null; fetch: (...a: unknown[]) => Promise<Response> };
  w.__wxDlUrl = null;
  if (w.__wxDlInstalled) return true;
  w.__wxDlInstalled = true;
  const isDl = (s: unknown): string | null => {
    if (typeof s !== 'string') return null;
    const proto = s.indexOf('//') === 0 && s.length > 2;
    if (!/^https?:\/\//.test(s) && !proto) return null;
    if (/storage\.jd\.com/i.test(s) || /\.(xlsx?|csv|zip)(\?|$)/i.test(s) || /[?&](Signature|AccessKey|Expires)=/i.test(s)) {
      return proto ? 'https:' + s : s;
    }
    return null;
  };
  const find = (o: unknown): string | null => {
    if (o == null) return null;
    if (typeof o === 'string') return isDl(o);
    if (typeof o !== 'object') return null;
    for (const v of Object.values(o as Record<string, unknown>)) { const u = find(v); if (u) return u; }
    return null;
  };
  const scan = (t: string) => { if (!t || w.__wxDlUrl) return; try { const u = find(JSON.parse(t)); if (u) w.__wxDlUrl = u; } catch { /* 非 JSON */ } };
  const of = w.fetch;
  w.fetch = function (this: unknown, ...a: unknown[]) {
    return of.apply(this, a).then((r: Response) => { try { r.clone().text().then(scan); } catch { /* noop */ } return r; });
  } as typeof w.fetch;
  const os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...a: unknown[]) {
    try { this.addEventListener('load', () => { try { scan(this.responseText); } catch { /* noop */ } }); } catch { /* noop */ }
    return (os as (...x: unknown[]) => void).apply(this, a);
  };
  return true;
}

/** 注入下载中心页面：找「taskName 含目标日期 + 已就绪（非正在生成）」的最新任务行，点它的下载。
 *  通用启发式（不写死京东 DOM）：行容器文本含日期且不含「正在生成/生成中/排队」，
 *  行内找文本正好是「下载」的可点元素。返回点没点到 + 是否有同日期但还在生成的行。 */
function clickReadyDownloadForDate(targetDate: string): { clicked: boolean; generating: boolean; rows: number; sample?: string } {
  const rowSel = 'tr,[class*="row"],[class*="Row"],li';
  const rows = Array.from(document.querySelectorAll(rowSel));
  let generating = false;
  let matched = 0;
  let firstDateRow: Element | null = null;
  for (const row of rows) {
    const txt = row.textContent || '';
    // 日期必须出现在文件名里（_日期_ / _日期 形式），不能是创建时间列——京东文件名
    // 是 ..._2026-06-05_2026-06-05，创建时间却可能是别的日子（06-05 的数据 06-06 生成）。
    if (txt.indexOf('_' + targetDate) < 0 && txt.indexOf(targetDate + '_') < 0) continue;
    matched++;
    if (!firstDateRow) firstDateRow = row;
    if (/正在生成|生成中|处理中|排队中?|准备中/.test(txt)) { generating = true; continue; }
    const clickable = Array.from(row.querySelectorAll('a,button,[role="button"]')).find((e) => {
      const t = (e.textContent || '').trim();
      return t === '下载' && (e as HTMLElement).offsetParent !== null;
    });
    if (clickable) {
      const el = clickable as HTMLElement;
      // JMT 是 React 组件，光 .click() 可能不触发；补完整 pointer+mouse 事件序列。
      try { el.scrollIntoView({ block: 'center' }); } catch { /* noop */ }
      for (const type of ['pointerover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        try {
          const Ctor = type.indexOf('pointer') === 0 ? PointerEvent : MouseEvent;
          el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window }));
        } catch { try { el.click(); } catch { /* noop */ } }
      }
      // 回传被点那行的真实文本（含状态列）——诊断它点的时候到底是「已生成」还是还在生成。
      const rowText = (row.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 260);
      return { clicked: true, generating: false, rows: matched, sample: 'CLICKED-row: ' + rowText };
    }
  }
  // 没点到 → 抓全真实 DOM 回去诊断，对着真页面写死选择器（不再盲猜、一次到位）。
  let sample = 'frame=' + location.href.slice(0, 90) + ' ‖ ';
  try {
    // 所有「下载」叶子元素：标签 + class + 文字——直接告诉我该点谁
    const dlEls = Array.from(document.querySelectorAll('a,button,span,div,i'))
      .filter((e) => e.children.length === 0 && /下载/.test(e.textContent || ''))
      .slice(0, 10)
      .map((e) => e.tagName.toLowerCase() + '.' + String((e as HTMLElement).className || '').trim().split(/\s+/).slice(0, 3).join('.') + '="' + (e.textContent || '').trim().slice(0, 10) + '"');
    const rowHtml = firstDateRow
      ? (firstDateRow as HTMLElement).outerHTML.replace(/\s+/g, ' ').slice(0, 3000)
      : '(页面没有含日期 ' + targetDate + ' 的行)';
    const tbl = document.querySelector('table,[class*="table" i],[class*="list" i]');
    sample += '下载元素=[' + dlEls.join(' | ') + '] ‖ dateRow=' + rowHtml
      + (firstDateRow ? '' : ' ‖ table=' + ((tbl as HTMLElement | null)?.outerHTML.replace(/\s+/g, ' ').slice(0, 1800) ?? '(无)'));
  } catch (e) { sample += 'sample err: ' + (e as Error).message; }
  return { clicked: false, generating, rows: matched, sample };
}

async function runJdDownloadCenter(
  script: Script,
  chainIdx: number,
  startedAt: number,
  userParams: Record<string, string>
): Promise<RunResult> {
  const apiParams = script.apiParams ?? [];
  const resolvedValues = resolveValues(apiParams, userParams);
  const reportDate = pickReportDate(resolvedValues);
  const dcUrl = downloadCenterUrlFromSteps(script.steps);
  const chain = applyValuesToChains(script.apiChains!, apiParams, resolvedValues)[chainIdx];

  const fail = (error: string): RunResult => ({
    startedAt, endedAt: Date.now(), status: 'failed', error,
    downloadedFiles: active ? [...active.downloadedFiles] : [],
  });

  if (!reportDate) return fail('京东下载中心流：拿不到报表日期（脚本没暴露 begin_date 参数？）');
  if (!dcUrl) return fail('京东下载中心流：录制步骤里找不到下载中心页面 URL');

  const tab = await openOrFocusTab(script.targetUrl);
  if (tab.id === undefined) return fail('无法获取 tab id');
  const tabId = tab.id;
  await waitForTabComplete(tabId);

  active = {
    scriptId: script.id, script, tabId, startedAt, downloadedFiles: [],
    lastDoneStepIndex: -1, drainEndsAt: null, drainTimer: null, resolve: () => {},
    mode: 'api', apiFilenameOverrides: [], resolvedParamValues: resolvedValues,
  };
  const aborted = () => !active || active.scriptId !== script.id || active.tabId !== tabId;

  console.log('[jd-dc] submit 建任务 date=', reportDate, 'dcUrl=', dcUrl);
  const sub = await replayApiChain(tabId, chain, { submitOnly: true });
  if (!sub.ok) return fail('京东建任务失败：' + (sub.error ?? '未知'));

  await chrome.tabs.update(tabId, { url: dcUrl });
  await waitForTabComplete(tabId);

  const filesBefore = active.downloadedFiles.length;
  let dlUrl: string | null = null;
  // SPA：reload 后异步渲染表格，别 reload-spam。每轮(重)装 MAIN-world 抓取钩子（reload 会清掉），
  // 点下载后京东页面调 getFileLink → 钩子截下签名 URL → 我们后台 chrome.downloads 下（合成点击
  // 没用户手势、京东自己的下载会被浏览器拦，所以走「截 URL + 后台下」这条）。
  for (let i = 0; i < 30 && !dlUrl; i++) {
    if (aborted()) return fail('用户中止');
    await new Promise((r) => setTimeout(r, 2500)); // 给 SPA 异步渲染时间
    try {
      await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: installJdDlCapture });
      const inj = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: clickReadyDownloadForDate, args: [reportDate] });
      const outs = inj.map((r) => r.result as { clicked: boolean; generating: boolean; rows: number; sample?: string } | undefined).filter(Boolean) as { clicked: boolean; generating: boolean; rows: number; sample?: string }[];
      const anyClicked = outs.some((o) => o.clicked);
      const totalRows = outs.reduce((a, o) => a + (o.rows || 0), 0);
      const anyGenerating = outs.some((o) => o.generating);
      console.log('[jd-dc] 找下载 attempt', i, 'rows=', totalRows, 'clicked=', anyClicked, 'generating=', anyGenerating);
      if (anyClicked) {
        const clickedSample = outs.find((o) => o.clicked)?.sample;
        if (clickedSample) console.log('[jd-dc]', clickedSample);
        // 点完轮询钩子截到的签名 URL（getFileLink 异步返回，给几秒），只认含目标日期的。
        for (let j = 0; j < 12 && !dlUrl; j++) {
          await new Promise((r) => setTimeout(r, 800));
          const cap = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: () => (window as unknown as { __wxDlUrl?: string | null }).__wxDlUrl ?? null });
          const u = cap[0]?.result as string | null | undefined;
          if (u && u.indexOf(reportDate) >= 0) dlUrl = u;
          else if (u) console.log('[jd-dc] 截到 URL 但日期不符，跳过:', u.slice(0, 100));
        }
        if (!dlUrl) console.log('[jd-dc] 点了但没截到含', reportDate, '的下载 URL');
        break;
      }
      if (anyGenerating || (i > 0 && i % 6 === 0)) {
        await chrome.tabs.reload(tabId);
        await waitForTabComplete(tabId);
      }
    } catch (e) {
      console.warn('[jd-dc] executeScript err:', (e as Error).message);
    }
  }

  if (!dlUrl) {
    try {
      const inj = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: clickReadyDownloadForDate, args: [reportDate] });
      inj.forEach((r, fi) => {
        const s = (r.result as { sample?: string } | undefined)?.sample;
        if (!s) return;
        for (let c = 0; c < s.length; c += 1800) console.log(`[jd-dc] DOM sample f${fi} [${c}/${s.length}]: ${s.slice(c, c + 1800)}`);
      });
    } catch { /* noop */ }
    return fail(`下载中心：没拿到「${reportDate}」的下载链接（点没点到 / 有没有就绪任务 见 [jd-dc] 日志）`);
  }

  // 拿到签名 URL → 后台 chrome.downloads 下（无需用户手势）→ downloads.ts 按 active 会话归档。
  console.log('[jd-dc] 截到下载 URL，后台下:', dlUrl.slice(0, 110));
  let fname = 'jd-export.xlsx';
  try { fname = decodeURIComponent((dlUrl.split('?')[0].split('/').pop()) || fname); } catch { /* noop */ }
  try {
    const downloadId = await chrome.downloads.download({ url: dlUrl, filename: fname, conflictAction: 'uniquify' });
    const v = await waitForDownloadValidation(downloadId, extractExt(fname));
    if (!v.ok) return fail('下载校验失败：' + v.reason);
  } catch (e) {
    return fail('chrome.downloads 下载失败：' + (e as Error).message);
  }
  for (let i = 0; i < 20; i++) {
    if (active && active.downloadedFiles.length > filesBefore) {
      return { startedAt, endedAt: Date.now(), status: 'success', downloadedFiles: [...active.downloadedFiles] };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { startedAt, endedAt: Date.now(), status: 'success', downloadedFiles: active ? [...active.downloadedFiles] : [] };
}

/** 京准通(jzt)异步导出专用流（第一版：复用已开 tab 跑标准 submit→poll→download，先观察机制）。
 *  和 jdsz 同源但 jzt SPA reload 会超时，所以复用已加载的 tab、不 reload。 */
async function runJztReport(
  script: Script,
  chainIdx: number,
  startedAt: number,
  userParams: Record<string, string>
): Promise<RunResult> {
  const apiParams = script.apiParams ?? [];
  const resolvedValues = resolveValues(apiParams, userParams);
  // 用**原始**录制链，不走 applyValuesToChains——日期字段我们下面照 UI 显式设，
  // 避免参数路径覆盖不全 + 别把 lastEditTime/id 这些瞎替换了。
  const origChain = script.apiChains![chainIdx];
  const fail = (error: string): RunResult => ({
    startedAt, endedAt: Date.now(), status: 'failed', error,
    downloadedFiles: active ? [...active.downloadedFiles] : [],
  });

  // 复用已打开的 jzt tab（已登录+已加载），不 reload——SPA reload 30s 不 complete。
  const existing = await chrome.tabs.query({ url: matchPattern(script.targetUrl) });
  let tabId: number;
  if (existing[0]?.id !== undefined) {
    tabId = existing[0].id;
    console.log('[jzt] 复用已打开 tab', tabId, '(不 reload)');
  } else {
    const t = await createBackgroundTab(script.targetUrl);
    if (t.id === undefined) return fail('无法创建 jzt tab');
    tabId = t.id;
    await waitForTabReadyTolerant(tabId);
    console.log('[jzt] 新建 tab', tabId);
  }

  active = {
    scriptId: script.id, script, tabId, startedAt, downloadedFiles: [],
    lastDoneStepIndex: -1, drainEndsAt: null, drainTimer: null, resolve: () => {},
    mode: 'api', apiFilenameOverrides: [], resolvedParamValues: resolvedValues,
  };

  const submit = origChain.submit;
  if (!submit?.bodyText) return fail('jzt: 录制链缺 submit body');

  // 照 UI 改日期那套：拿原始 body，只改 5 个日期字段（startTime/endTime/startTimeStr/endTimeStr
  // + fileName 里的紧凑日期），id/lastEditTime 等一律不动。对比 UI 抓包确认：换日期就是同一个 id、
  // 只动这几个字段，服务器就按请求日期生成。begin/end 支持区间。
  const beginDate = resolvedValues['begin_date'] ?? pickReportDate(resolvedValues);
  const endDate = resolvedValues['end_date'] ?? beginDate;
  if (!beginDate || !endDate) return fail('jzt: 解析不出请求日期');
  let bodyText: string;
  try {
    const b = JSON.parse(submit.bodyText) as Record<string, unknown>;
    b.startTime = beginDate; b.startTimeStr = beginDate;
    b.endTime = endDate; b.endTimeStr = endDate;
    if (typeof b.fileName === 'string') {
      b.fileName = b.fileName.replace(/\d{8}_\d{8}/, `${beginDate.replace(/-/g, '')}_${endDate.replace(/-/g, '')}`);
    }
    bodyText = JSON.stringify(b);
    console.log('[jzt] 日期字段已设', beginDate, '~', endDate, '| fileName=', b.fileName);
  } catch {
    return fail('jzt: submit body 非 JSON，无法设日期');
  }

  // 自己在页面里发 downloadData，拿完整响应——response.data.urlCsv 直接是签名 CSV 下载链。
  // 不走 replayApiChain 的通用提取（它会抓到 urlJson）。headers 用录制时的（cookie 走 credentials）。
  const headers: Record<string, string> = {};
  for (const h of submit.requestHeaders ?? []) {
    const n = h.name.toLowerCase();
    if (['host', 'cookie', 'content-length', 'connection', 'accept-encoding'].includes(n)) continue;
    if (n.startsWith('sec-') || n.startsWith(':') || h.value === undefined) continue;
    headers[h.name] = h.value;
  }
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';

  console.log('[jzt] 发 downloadData，date=', pickReportDate(resolvedValues));
  const exec = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN',
    func: async (url: string, body: string, hdrs: Record<string, string>) => {
      try {
        const r = await fetch(url, { method: 'POST', headers: hdrs, body, credentials: 'include' });
        return { status: r.status, text: await r.text() };
      } catch (e) { return { status: 0, text: '', error: String(e) }; }
    },
    args: [submit.url, bodyText, headers],
  });
  const sr = exec[0]?.result as { status: number; text: string; error?: string } | undefined;
  console.log('[jzt] downloadData status', sr?.status, 'resp[0..400]:', (sr?.text || sr?.error || '(空)').slice(0, 400));
  if (!sr || sr.status !== 200) return fail('jzt: downloadData HTTP ' + (sr?.status ?? '?') + ' ' + (sr?.error ?? ''));

  let urlCsv: string | undefined;
  try {
    const j = JSON.parse(sr.text) as { data?: Record<string, unknown> };
    const d = j.data ?? {};
    urlCsv = (d.urlCsv ?? d.csvUrl ?? d.url ?? d.downloadUrl) as string | undefined;
  } catch { /* 非 JSON */ }
  if (!urlCsv || !/^https?:/.test(urlCsv)) return fail('jzt: 响应里没拿到 urlCsv，resp=' + (sr.text || '').slice(0, 200));
  console.log('[jzt] urlCsv=', urlCsv.slice(0, 120));

  // 报表异步生成：urlCsv 是预签名链，但文件可能还没生成好（立刻取拿到 JSON 错误 → SERVER_BAD_CONTENT）。
  // 后台 fetch 探测就绪（<all_urls> 权限，无 CORS）——探测不落文件、不堆垃圾；确认是 CSV 才 download 一次。
  const reportDate = pickReportDate(resolvedValues) ?? 'report';
  const fname = `京准通_${reportDate}.csv`;
  const filesBefore = active?.downloadedFiles.length ?? 0;
  let lastInfo = '';
  for (let attempt = 0; attempt < 24; attempt++) {
    if (!active || active.scriptId !== script.id) return fail('用户中止');
    try {
      // Range 只取头部——别为读 120 字符把整张报表(可能几 MB)全量拉进内存。
      const probe = await fetch(urlCsv, { headers: { Range: 'bytes=0-255' } });
      const ct = (probe.headers.get('content-type') || '').toLowerCase();
      const head = (await probe.text()).trimStart().slice(0, 120); // trimStart 顺带去掉 BOM
      // 收紧：CSV 表头不以 {/[ 开头且首行含逗号；未就绪返回的是 JSON 错误体（{...}）→ 排除。
      const looksCsv = probe.ok && !ct.includes('json') && !head.startsWith('{') && !head.startsWith('[') && head.includes(',');
      if (looksCsv) {
        const dlId = await chrome.downloads.download({ url: urlCsv, filename: fname, conflictAction: 'uniquify' });
        const v = await waitForDownloadValidation(dlId, 'csv');
        if (v.ok) {
          for (let i = 0; i < 20; i++) {
            if (active && active.downloadedFiles.length > filesBefore) break;
            await new Promise((r) => setTimeout(r, 500));
          }
          return { startedAt, endedAt: Date.now(), status: 'success', downloadedFiles: active ? [...active.downloadedFiles] : [] };
        }
        lastInfo = '下载校验失败:' + v.reason;
      } else {
        lastInfo = `ct=${ct} head=${head.replace(/\s+/g, ' ').slice(0, 70)}`;
      }
    } catch (e) { lastInfo = 'probe 错误:' + (e as Error).message; }
    if (attempt === 0 || attempt % 4 === 3) console.log('[jzt] 探测就绪 attempt', attempt, '：', lastInfo, '→ 等 3s');
    await new Promise((r) => setTimeout(r, 3000));
  }
  return fail('jzt 报表生成超时(72s)未就绪：' + lastInfo);
}

/** 等 tab 可用，但**不硬失败**：'complete' 或宽限超时都 resolve。jzt 这类重 SPA 的 load
 *  事件可能因挂着的子资源永不触发，硬等 complete 会误判超时。 */
async function waitForTabReadyTolerant(tabId: number, graceMs = 8000): Promise<void> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') return;
  } catch { return; }
  await new Promise<void>((resolve) => {
    const cleanup = () => { chrome.tabs.onUpdated.removeListener(onUpdated); clearTimeout(timer); };
    const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && info.status === 'complete') { cleanup(); resolve(); }
    };
    const timer = setTimeout(() => { cleanup(); resolve(); }, graceMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function doRun(script: Script, startedAt: number): Promise<RunResult> {
  const tab = await openOrFocusTab(script.targetUrl);
  if (tab.id === undefined) throw new Error('无法获取 tab id');
  const tabId = tab.id;
  console.log('[webxport] doRun: tab id=', tabId, 'url=', tab.url);

  await waitForTabComplete(tabId);
  console.log('[webxport] doRun: tab complete, sending replay/start');

  return new Promise<RunResult>((resolve) => {
    // 慢异步导出平台 drain 窗口放宽到 180s——整单超时也要跟着加同样的余量，
    // 否则步骤耗时 + 长 drain 会被 5min 硬顶掐在 drain 半路。
    const runTimeoutMs = RUN_TIMEOUT_MS + (initialDrainMs(script.targetUrl) - DRAIN_INITIAL_DEFAULT_MS);
    const timeout = setTimeout(() => {
      console.log('[webxport] doRun: run timeout fired');
      resolve({
        startedAt,
        endedAt: Date.now(),
        status: 'failed',
        error: `运行超时（${Math.round(runTimeoutMs / 1000)}秒）`,
        downloadedFiles: active ? [...active.downloadedFiles] : [],
      });
    }, runTimeoutMs);

    active = {
      scriptId: script.id,
      script,
      tabId,
      startedAt,
      downloadedFiles: [],
      lastDoneStepIndex: -1,
      drainEndsAt: null,
      drainTimer: null,
      resolve: (r) => {
        clearTimeout(timeout);
        resolve(r);
      },
      mode: 'click',
      apiFilenameOverrides: [],
    };

    dispatchReplay(tabId, script, 0).then(
      () => console.log('[webxport] doRun: replay/start delivered'),
      (e) => {
        console.log('[webxport] doRun: replay/start delivery failed:', (e as Error).message);
        clearTimeout(timeout);
        resolve({
          startedAt,
          endedAt: Date.now(),
          status: 'failed',
          error: `无法连接到目标 tab：${(e as Error).message}`,
          downloadedFiles: [],
        });
      }
    );
  });
}

/** Dispatch replay/start to the frame whose URL matches the step's recorded frameUrl.
 *  Old steps without frameUrl run in the top frame. */
async function dispatchReplay(tabId: number, script: Script, fromIndex: number): Promise<void> {
  const step = script.steps[fromIndex];
  const frameUrl = step && 'frameUrl' in step ? step.frameUrl : undefined;
  const frameId = await resolveFrameId(tabId, frameUrl);
  if (!active || active.tabId !== tabId) return;
  await deliverToFrame(tabId, frameId, { type: 'replay/start', script, fromIndex });
}

/** DOM 读取步骤回传的结构化表 → CSV → chrome.downloads(归档进 webxport/<folder>/,
 *  downloads.ts 的 onDeterminingFilename 接管前缀)。UTF-8 + BOM 让 Excel 正确识别中文。
 *  MVP 用 data: URL(商品排行这类小表足够;超大表二期改 Blob)。 */
function saveReadTableResult(msg: { text?: string; headers?: string[]; rows?: string[][]; label?: string; firstRowHtml?: string; nextPageCandidates?: string[]; pickDiag?: string; pageDiag?: string }): void {
  if (!active) return;
  // 结构诊断进背景日志(content console 捞不到,这里 log 让 get_recent_logs 能看到真实结构)。
  if (msg.pickDiag) console.log('[webxport][read-table] 选区:', msg.pickDiag);
  if (msg.pageDiag) console.log('[webxport][read-table] 翻页:', msg.pageDiag);
  if (msg.firstRowHtml) console.log('[webxport][read-table] 第一数据行 outerHTML:', msg.firstRowHtml);
  if (msg.nextPageCandidates?.length) console.log('[webxport][read-table] 下一页候选:', msg.nextPageCandidates.join(' ‖ '));
  else console.log('[webxport][read-table] 下一页候选: (无——翻页可能因此没触发)');

  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const base = (msg.label || active.script.name || '数据表').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);

  // 🆕 默认路径:抓到的区域渲染文本(已含引导头)→ 存 .txt,交调用的 AI agent 自己解析。
  if (msg.text !== undefined) {
    const url = 'data:text/plain;charset=utf-8,' + encodeURIComponent('﻿' + msg.text);
    const filename = `${base}_${stamp}.txt`;
    console.log('[webxport] read-table → 渲染文本', msg.text.length, 'chars →', filename);
    chrome.downloads.download({ url, filename, conflictAction: 'uniquify' })
      .then((id) => { console.log('[webxport] read-table txt queued id=', id); active?.downloadedFiles.push(filename); })
      .catch((e) => console.warn('[webxport] read-table txt save failed:', (e as Error).message));
    return;
  }

  // 可选结构化模式(非默认):逐行清洗 → CSV。名-ID/数值-环比拆列 / 空列丢 / 非数据行滤。
  const cleaned = cleanTable({ headers: msg.headers ?? [], rows: msg.rows ?? [] });
  const url = 'data:text/csv;charset=utf-8,' + encodeURIComponent('﻿' + rowsToCsv(cleaned));
  const filename = `${base}_${stamp}.csv`;
  console.log('[webxport] read-table → CSV', cleaned.rows.length, 'rows', cleaned.headers.length, 'cols →', filename);
  chrome.downloads.download({ url, filename, conflictAction: 'uniquify' })
    .then((id) => { console.log('[webxport] read-table CSV queued id=', id); active?.downloadedFiles.push(filename); })
    .catch((e) => console.warn('[webxport] read-table CSV save failed:', (e as Error).message));
}

export function handleContentMessage(msg: ContentToBackground): void {
  console.log('[webxport] handleContentMessage:', msg.type, 'active?', !!active, 'mode=', active?.mode);
  if (!active) return;
  // API 模式直接忽略 content script 的事件——免得 click replay 被旁路触发
  if (active.mode === 'api') return;

  if (msg.type === 'replay/table-data') {
    saveReadTableResult(msg);
    return;
  }

  if (msg.type === 'replay/step-done') {
    if (msg.index > active.lastDoneStepIndex) {
      active.lastDoneStepIndex = msg.index;
    }
    return;
  }

  if (msg.type === 'replay/complete') {
    if (active.drainEndsAt === null) {
      console.log('[webxport] replay complete, draining for trailing downloads');
      active.drainEndsAt = Date.now() + initialDrainMs(active.script.targetUrl);
      scheduleDrainCheck();
    }
    return;
  }

  if (msg.type === 'replay/step-failed') {
    // 背景侧记一笔失败原因(含 read-table 的结构诊断)——log-buffer 只拦背景 console,
    // content 的 console 捞不到,所以在这里 warn 让 get_recent_logs 能看到失败详情。
    console.warn('[webxport] replay step-failed @', msg.index, ':', msg.error);
    // 尾部「关弹窗」装饰性步骤超时 ≠ run 失败：导出多半已触发，文件还在服务端生成。
    // 判死 + cancelDrain 会让 50-80s 后落地的真文件无 session 可归档（2026-07-16
    // 淘宝星河栽点）。容错 = 当作 replay 正常收尾，照常进 drain 等 trailing download。
    // 认定条件收得很窄（只认关弹窗 click 的「超时未找到元素」，且其后无真业务步骤），
    // 见 shared/replay-tolerance.ts + test/replay-tolerance.test.ts 的防误杀单测。
    if (isTolerableTrailingFailure(active.script.steps, msg.index, msg.error)) {
      console.warn('[webxport] step', msg.index, '尾部关弹窗步骤失败——容错跳过，照常 drain:', msg.error);
      if (active.drainEndsAt === null) {
        active.drainEndsAt = Date.now() + initialDrainMs(active.script.targetUrl);
        scheduleDrainCheck();
      }
      return;
    }
    cancelDrain();
    finish({
      startedAt: active.startedAt,
      endedAt: Date.now(),
      status: 'failed',
      error: msg.error,
      failedAtStep: msg.index,
      downloadedFiles: [...active.downloadedFiles],
    });
    return;
  }

  if (msg.type === 'replay/frame-switch') {
    const fromIndex = msg.index;
    const session = active;
    dispatchReplay(session.tabId, session.script, fromIndex).catch((e) => {
      if (!active) return;
      cancelDrain();
      finish({
        startedAt: active.startedAt,
        endedAt: Date.now(),
        status: 'failed',
        error: `frame 切换失败：${(e as Error).message}`,
        failedAtStep: fromIndex,
        downloadedFiles: [...active.downloadedFiles],
      });
    });
    return;
  }
}

function scheduleDrainCheck(): void {
  if (!active || active.drainEndsAt === null) return;
  if (active.drainTimer !== null) clearTimeout(active.drainTimer);
  const remaining = active.drainEndsAt - Date.now();
  if (remaining <= 0) {
    finalizeDrain();
    return;
  }
  active.drainTimer = setTimeout(() => {
    if (!active || active.drainEndsAt === null) return;
    if (Date.now() >= active.drainEndsAt) {
      finalizeDrain();
    } else {
      scheduleDrainCheck();
    }
  }, remaining);
}

function finalizeDrain(): void {
  if (!active) return;
  console.log('[webxport] drain complete, files captured:', active.downloadedFiles.length);
  finish({
    startedAt: active.startedAt,
    endedAt: Date.now(),
    status: 'success',
    downloadedFiles: [...active.downloadedFiles],
  });
}

function cancelDrain(): void {
  if (!active) return;
  if (active.drainTimer !== null) {
    clearTimeout(active.drainTimer);
    active.drainTimer = null;
  }
  active.drainEndsAt = null;
}

function finish(result: RunResult): void {
  if (!active) return;
  cancelDrain();
  active.resolve(result);
}

// ─────────────────────────────────────────────────────────────────────
// 签名重生成：小红书广告系 (千帆推广 / 聚光 / 千帆广告) 的 _webmsxyw
// ─────────────────────────────────────────────────────────────────────

interface XhsSig { xs: string; xt: number }

/** Call the page's own window._webmsxyw(url, body) in MAIN world to compute
 *  a fresh X-s + X-t for the (substituted) request. */
async function getXhsSignFromPage(
  tabId: number,
  url: string,
  bodyText?: string
): Promise<XhsSig | null> {
  // _webmsxyw wants the path (and query), not the full URL with host
  let pathAndQuery: string;
  try {
    const u = new URL(url);
    pathAndQuery = u.pathname + u.search;
  } catch {
    pathAndQuery = url;
  }

  // single-spa apps may lazy-load the signing module after the page reports
  // 'complete'. Retry generously: 15 × 500ms = 7.5s.
  let lastStatus = 'never-tried';
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const r = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (u: string, b: string) => {
          const fn = (window as unknown as { _webmsxyw?: (u: string, b: string) => unknown })._webmsxyw;
          if (typeof fn !== 'function') return { unavailable: true };
          try {
            const out = fn(u, b) as Record<string, unknown> | undefined;
            if (!out) return { empty: true };
            const xs = out['X-s'] ?? out['x-s'];
            const xt = out['X-t'] ?? out['x-t'];
            return { xs, xt };
          } catch (e) {
            return { error: (e as Error).message };
          }
        },
        args: [pathAndQuery, bodyText ?? ''],
      });
      const res = r[0]?.result as { unavailable?: boolean; xs?: string; xt?: number; error?: string; empty?: boolean } | undefined;
      if (res?.xs && typeof res.xt === 'number') {
        return { xs: res.xs, xt: res.xt };
      }
      if (res?.unavailable) lastStatus = 'unavailable';
      else if (res?.empty) lastStatus = 'empty';
      else if (res?.error) lastStatus = 'error: ' + res.error;
      else lastStatus = 'unknown';
    } catch (e) {
      lastStatus = 'executeScript err: ' + ((e as Error)?.message ?? String(e));
    }
    await new Promise(r => setTimeout(r, 500));
  }
  console.warn('[api-replay] xhs sign retry exhausted, last status:', lastStatus);
  return null;
}

function injectXhsSignHeaders(req: CapturedRequest, sig: XhsSig): void {
  if (!req.requestHeaders) return;
  for (const h of req.requestHeaders) {
    const n = h.name.toLowerCase();
    if (n === 'x-s') h.value = sig.xs;
    if (n === 'x-t') h.value = String(sig.xt);
  }
}

function extractExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i).toLowerCase() : '';
}

async function openOrFocusTab(url: string, tolerant = false): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ url: matchPattern(url) });
  if (tabs[0] && tabs[0].id !== undefined) {
    const tabId = tabs[0].id;
    if (tabs[0].url === url) {
      await reloadAndWait(tabId, TAB_LOAD_TIMEOUT_MS, tolerant);
    } else {
      await chrome.tabs.update(tabId, { url });
    }
    return tabs[0];
  }
  return createBackgroundTab(url);
}

/** chrome.tabs.reload() resolves immediately, before the tab actually navigates.
 *  Listen for a full loading→complete cycle so callers know the page is fresh. */
async function reloadAndWait(tabId: number, timeoutMs = TAB_LOAD_TIMEOUT_MS, tolerant = false): Promise<void> {
  return new Promise((resolve, reject) => {
    let sawLoading = false;
    const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo) => {
      if (id !== tabId) return;
      if (info.status === 'loading') sawLoading = true;
      if (info.status === 'complete' && sawLoading) {
        cleanup();
        resolve();
      }
    };
    const onRemoved = (id: number) => {
      if (id !== tabId) return;
      cleanup();
      reject(new Error('目标 tab 在 reload 过程中被关闭'));
    };
    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      cleanup();
      // tolerant：BigSeller 这类重 SPA 的页面常因挂着的子资源/长连接永不触发 complete，
      // 硬等会误判超时、还没开始重放就死。reload 已触发、页面在重载，宽容继续——
      // cookies 在导航时就已就位，后续 submit 的 fetch 照样能跑。
      if (tolerant) {
        console.warn(`[webxport] reload 未在 ${timeoutMs}ms 内 complete，宽容继续（重 SPA）`);
        resolve();
      } else {
        reject(new Error(`reload 等待超时（${timeoutMs}ms）`));
      }
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.reload(tabId).catch((e) => {
      cleanup();
      reject(e);
    });
  });
}

function matchPattern(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}*`;
  } catch {
    return url;
  }
}

async function waitForTabComplete(tabId: number, timeoutMs = TAB_LOAD_TIMEOUT_MS): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === 'complete') return;

  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
    };
    const onUpdated = (id: number, info: chrome.tabs.TabChangeInfo) => {
      if (id === tabId && info.status === 'complete') {
        cleanup();
        resolve();
      }
    };
    const onRemoved = (id: number) => {
      if (id === tabId) {
        cleanup();
        reject(new Error('目标 tab 在加载完成前被关闭'));
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`tab 加载超时（${timeoutMs}ms）`));
    }, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}
