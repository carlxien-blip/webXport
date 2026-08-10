export interface SelectorBundle {
  css: string;
  xpath: string;
  textContent: string | null;
  tagName: string;
  attributes: Record<string, string>;
}

export type Step =
  | ClickStep
  | InputStep
  | WaitStep
  | ReadTableStep;

export interface ClickStep {
  kind: 'click';
  selector: SelectorBundle;
  recordedAt: number;
  /** URL of the frame where this step was recorded. Absent on pre-frame-aware scripts. */
  frameUrl?: string;
  /** Chrome tab id where this step happened (capture-time only — meaningless on replay).
   *  Used by chain detector to group clicks with fetches that came from the same tab,
   *  for multi-tab download flows (PDD: click "导出" in root → click "下载" in child). */
  originTabId?: number;
}

export interface InputStep {
  kind: 'input';
  selector: SelectorBundle;
  value: string;
  recordedAt: number;
  frameUrl?: string;
  originTabId?: number;
}

export interface WaitStep {
  kind: 'wait';
  reason: 'mutation-quiet' | 'network-idle';
  timeoutMs: number;
}

/** DOM 读取步骤(2026-07-23,「抓纯数据接口(无下载)」DOM 路线 MVP):录制时用户标记一张
 *  已渲染的数据表,重放时逐行×逐格读 textContent → 结构化 → CSV。零额外网络请求、无 sign。 */
export interface ReadTableStep {
  kind: 'read-table';
  /** 表容器选择器(用户标记的那张数据表:<table> / role=grid / 包着行的容器)。 */
  selector: SelectorBundle;
  /** 经典页码翻页上限——重放时点「下一页」聚合多页,防跑飞。缺省 = 单页。 */
  maxPages?: number;
  /** CSV 文件名用的可读标签。 */
  label?: string;
  recordedAt: number;
  frameUrl?: string;
  originTabId?: number;
}

export interface ArchiveConfig {
  /** Subfolder name under `Downloads/webxport/`. Date will be appended automatically. */
  folderName: string;
}

export interface ScheduleConfig {
  /** "HH:mm" 24h, local time. Empty string = no schedule. */
  timeOfDay: string;
}

export interface RunResult {
  startedAt: number;
  endedAt: number;
  status: 'success' | 'failed' | 'aborted';
  error?: string;
  failedAtStep?: number;
  downloadedFiles: string[];
  /** 这次跑用的哪种重放路径——直接决定「AI 传日期能不能起作用」：
   *  - 'api': 走 API replay，参数化日期生效（AI 传什么日期 server 返什么日期）
   *  - 'click': 走 click replay（直接 / API 失败 fallback 都算），日期固定为录制时选的范围
   *  - 'click_fallback': API replay 失败回退到 click 成了——参数化日期实际上没生效
   *  v0.3 引入；老 run 没这个字段，前端 / MCP 当 undefined 处理。 */
  mode?: 'api' | 'click' | 'click_fallback';
  /** 这次失败的诊断**真的发回服务器了吗**。popup 失败卡片上「✓ 诊断已自动发回作者」
   *  那句话只认它——以前只看 reportFailures 开关，而 click 路径压根没调上报，
   *  用户看到的是假的（2026-08-06 实证：1688 用户那次 click 失败生产库里零记录）。
   *  `undefined` = 老记录 / 还没打这个标的路径，按老行为显示。 */
  reported?: boolean;
  /** 下载文件的**绝对路径**（run 收尾时按 download id 从 chrome.downloads 查回的
   *  真实落点）。downloadedFiles 只是我们建议的相对路径（相对 Chrome 的下载目录），
   *  用户改过 Chrome「下载内容位置」或扩展的下载子目录后，靠相对路径猜绝对路径
   *  必然猜错——AI / MCP 找文件只该认这个字段。`undefined` = 老记录 / 没查到。 */
  downloadedPaths?: string[];
}

// v0.2: API chain capture/replay types.
// These describe a captured HTTP request from chrome.webRequest during recording,
// and the inferred chain (submit → poll → final) that produces a download.

export interface CapturedRequest {
  requestId: string;
  url: string;
  method: string;
  /** chrome.webRequest.ResourceType as string, e.g. 'xmlhttprequest' | 'other' */
  type: string;
  /** Date.now() at request start, for ordering and download correlation */
  startedAt: number;
  /** Raw body decoded as UTF-8, when available */
  bodyText?: string;
  /** Form-encoded body, when applicable */
  bodyFormData?: Record<string, string[]>;
  /** Headers; selected ones may be useful at replay time (e.g. Content-Type, X-Csrf-Token) */
  requestHeaders?: Array<{ name: string; value?: string }>;
  responseStatus?: number;
  responseContentType?: string;
  responseContentLength?: number;
  /** Response body (text only, truncated to ~16KB). Captured by MAIN-world
   *  fetch/XHR interceptor — chrome.webRequest can't get this. Used for:
   *  (a) chain detection (e.g. spotting `data.download_url` in submit response),
   *  (b) diagnostic dumps when a chain fails. */
  responseBodyText?: string;
  /** True if response body was truncated (i.e. original was > 16KB). */
  responseBodyTruncated?: boolean;
  /** True if we intentionally skipped reading body (binary content). */
  responseBodyOmitted?: 'binary' | 'too-large' | 'error';
}

export interface ApiChain {
  /** chrome.downloads item id at capture time (informational only) */
  downloadId: number;
  downloadFilename: string;
  /** Optional submit POST (multi-step pattern: 千帆 etc.) */
  submit?: CapturedRequest;
  /** Zero or more poll GETs (multi-step pattern) */
  polls: CapturedRequest[];
  /** The request that produced the actual file blob */
  final: CapturedRequest;
  confidence: 'high' | 'medium' | 'low';
  /** Detection reasoning, for debug + popup display */
  reasons: string[];
}

/** v0.2 Phase 2: parameter exposed to AI / scheduler for date substitution. */
export type ApiParamType = 'date' | 'date_slash' | 'date_yyyymmdd' | 'date_unix_ms' | 'date_unix_s' | 'date_with_time';

/** Patch a fixed char range inside a URL query-value (e.g. 8-digit date in filename). */
export interface UrlPatch {
  /** Which captured request's URL to modify */
  target: 'submit' | 'final';
  /** Query-string param name (URLSearchParams key) */
  queryParam: string;
  /** Char range within the *decoded* value; [start, end) */
  start: number;
  end: number;
  /** Optional per-patch date format — needed when one param spans heterogeneous
   *  encodings (e.g. 抖店 begin_date appears as YYYYMMDD in filename and as
   *  YYYY/MM/DD inside the req_json_str JSON). Falls back to param.type when absent. */
  type?: ApiParamType;
}

export interface ApiParam {
  /** AI-facing name, e.g. "begin_date", "end_date", "date". */
  name: string;
  /** Date encoding in body/URL (determines format on injection). */
  type: ApiParamType;
  /** Which chain these substitutions apply to. */
  chainIndex: number;
  /** RFC 6901 JSON Pointers into submit.bodyText (parsed as JSON). */
  paths: string[];
  /** URL-query substring patches (for platforms that embed dates in filenames/URLs). */
  urlPatches?: UrlPatch[];
  /**
   * Default expression. Resolved at run time:
   *   "yesterday" / "today" / "Nd_ago" → rolling date
   *   "YYYY-MM-DD" literal → fixed date
   */
  default: string;
  /** Capture-time value, for popup display. */
  sample: string;
}

export interface Script {
  id: string;
  name: string;
  targetUrl: string;
  steps: Step[];
  archive: ArchiveConfig;
  schedule: ScheduleConfig;
  createdAt: number;
  updatedAt: number;
  /** Most recent first, capped at MAX_RUN_HISTORY in storage. */
  runs: RunResult[];
  /** v0.2: API chains captured during recording. Used for API replay (Phase 3+). */
  apiChains?: ApiChain[];
  /** v0.2 Phase 2: detected date params, exposed to AI via MCP. */
  apiParams?: ApiParam[];
  /** 重放路径选择（见 decisions.md ADR-006）。缺省 = 'auto'。
   *   - 'auto'  —— 平台感知：已验证平台走 API、新平台走 click、有 API 成功史不降级
   *   - 'click' —— 强制 click（多店 / 稳定：跟随当前登录店、避反爬；代价不能任意日期）
   *   - 'api'   —— 强制试 API（新平台用户主动 opt-in 秒级 + 任意日期，不一定支持） */
  replayMode?: 'auto' | 'click' | 'api';
  /** v0.2.x: 录制时所在 Chrome Profile 的 id（per-Profile 持久 UUID）。
   *  多店电商常见：店1 / 店2 各开一个 Profile，每个 Profile 登录不同店账号。
   *  云同步会把所有 Profile 的脚本拉到同账号的每个 Profile，靠这两个字段
   *  让 popup 标清楚归属，避免在错的 Profile 跑错店。 */
  ownerProfileId?: string;
  /** 用户给当前 Profile 起的友好名（"店2 小红书" 之类）。 */
  ownerProfileLabel?: string;
  /** 录制期间抓到的所有 POST 摘要（URL / 请求体 / 响应体片段）。诊断用：
   *  当 chain 检测漏掉关键 submit 时，用户能从这里看到真实抓到了哪些 POST。
   *  bounded：最多 30 条；每条 bodyText / responseBodyText 截到 500 字符。 */
  _debugPosts?: Array<{
    url: string;
    startedAt: number;
    status?: number;
    contentType?: string;
    bodySnippet?: string;
    respSnippet?: string;
    respOmitted?: string;
  }>;
}

export const MAX_RUN_HISTORY = 10;

export interface RecordingDraft {
  scriptId: string;
  name: string;
  targetUrl: string;
  steps: Step[];
  startedAt: number;
}
