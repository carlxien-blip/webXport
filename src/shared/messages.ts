import type { Script, Step, RunResult } from './types';

export type ContentToBackground =
  | { type: 'rec/step'; step: Step }
  | { type: 'state/query' }
  | { type: 'replay/step-done'; index: number }
  | { type: 'replay/step-failed'; index: number; error: string }
  | { type: 'replay/frame-switch'; index: number }
  | { type: 'replay/complete' }
  | {
      type: 'replay/table-data';
      index: number;
      /** 🆕 默认路径:抓区域渲染文本(innerText)+ 引导头,整段给 agent 自己解析,存 .txt。 */
      text?: string;
      /** 可选结构化模式(非默认):逐行解析后的表头/行,存 CSV。二者择一。 */
      headers?: string[];
      rows?: string[][];
      label?: string;
      /** 诊断(get_recent_logs 可捞):第一条数据行 outerHTML(截断)+ 「下一页」候选,
       *  让协调者看清 sycm 真实嵌套、验证清洗对不对、翻页为何没触发。 */
      firstRowHtml?: string;
      nextPageCandidates?: string[];
      /** 选区诊断:文本容器从哪来(标记自身/就近爬/全页扫)+ 数据行富度。 */
      pickDiag?: string;
      /** 翻页诊断:每页点了哪个下一页控件、行数变化、到第几页停。 */
      pageDiag?: string;
    }
  | {
      type: 'rec/response-body';
      url: string;
      method: string;
      startedAt: number;
      status: number;
      contentType: string | null;
      bodyText?: string;
      bodyTruncated?: boolean;
      bodyOmitted?: 'binary' | 'too-large' | 'error';
    };

export type BackgroundToContent =
  | { type: 'rec/start'; name: string; stepCount: number }
  | { type: 'rec/stop' }
  | { type: 'rec/step-count'; count: number }
  | { type: 'replay/start'; script: Script; fromIndex: number }
  | { type: 'replay/abort' };

export type PopupToBackground =
  | { type: 'rec/begin'; tabId: number; name: string }
  | { type: 'rec/end' }
  | { type: 'rec/cancel' }
  | { type: 'rec/state' }
  | { type: 'script/list' }
  | { type: 'script/get'; id: string }
  | { type: 'script/update'; script: Script }
  | { type: 'script/delete'; id: string }
  | { type: 'script/run'; id: string }
  | { type: 'script/abort' }
  | { type: 'script/run-state' }
  | { type: 'license/get'; forceFresh?: boolean }
  | { type: 'auth/get' }
  | { type: 'auth/logout' }
  | { type: 'update/get' }
  | { type: 'update/check' }
  | { type: 'sync/get' }
  | { type: 'sync/flush' }
  | { type: 'profile/get' }
  | { type: 'profile/set-label'; label: string }
  | { type: 'settings/get' }
  | { type: 'settings/set'; settings: SettingsWire }
  | { type: 'mcp/state' };

export interface McpStateWire {
  connected: boolean;
  /** 有几个 Profile 的 MCP 连接进来——不暴露具体端口号（属于内部实现细节）*/
  connectionCount: number;
  /** 第一次有 AI agent 真的调过本扩展的时间——onboarding step 3→4 解锁条件 */
  firstCallAt: number | null;
  /** 所有连进来的 mcp-server 报上的 version 列表（去重）。popup 跟扩展版本
   *  对比，错位时提示用户 `npm update -g @webxport/mcp`。 */
  serverVersions: string[];
}

/** 'starting' = 已经从运行队列拿到位置、但目标 tab 还在打开/加载，重放还没开始。
 *  慢站上 openOrFocusTab + waitForTabComplete 最长能占 30s，这段以前对外报
 *  running:false —— 横幅消失、排队数一起看不见，用户在这窗口点运行还不弹 confirm。 */
export type RunPhase = 'starting' | 'replay' | 'draining';

/** 上一次跑完的结果摘要——MCP get_run_status 在「没在跑」时也能拿到刚结束那次
 *  的真实文件落点（waitForResult=false 轮询的 AI 不用再翻 get_runs）。
 *  只存在于本次 Service Worker 生命周期内；SW 睡过一觉就没了（历史仍在 get_runs）。 */
export interface LastRunWire {
  scriptName: string;
  status: 'success' | 'failed' | 'aborted';
  endedAt: number;
  error?: string;
  mode?: RunResult['mode'];
  /** 相对 Chrome 下载目录的路径（老口径，兜底用）。 */
  downloadedFiles: string[];
  /** chrome.downloads 查回的真实绝对路径。找文件优先认它。 */
  downloadedPaths?: string[];
}

export type RunState =
  | { running: false; lastRun?: LastRunWire }
  | {
      running: true;
      scriptId: string;
      scriptName: string;
      doneSteps: number;
      totalSteps: number;
      phase: RunPhase;
      startedAt: number;
      downloadedFiles: number;
      /** 排在这个正在跑的任务后面、还在等的个数。定时任务同刻撞车时 > 0。 */
      queued: number;
    };

export type BackgroundToPopup =
  | { type: 'ok' }
  | { type: 'error'; error: string }
  | { type: 'rec/state-result'; recording: boolean; tabId?: number; stepCount?: number; name?: string }
  | { type: 'script/list-result'; scripts: Script[] }
  | { type: 'script/get-result'; script: Script | null }
  | { type: 'script/run-state-result'; state: RunState }
  | { type: 'license/result'; status: LicenseStatusWire }
  | { type: 'auth/result'; auth: AuthWire | null }
  | { type: 'update/result'; state: UpdateStateWire | null }
  | { type: 'sync/result'; state: SyncStateWire }
  | { type: 'profile/result'; profile: ProfileWire }
  | { type: 'settings/result'; settings: SettingsWire }
  | { type: 'mcp/state-result'; state: McpStateWire };

export interface ProfileWire {
  /** 店铺名身份。opt-in：没起名时为空串，id === label。 */
  id: string;
  /** 用户起的店名（"店2 小红书"）；没起名时为空串。 */
  label: string;
}

export interface AuthWire {
  email: string;
  name: string | null;
  loggedInAt: number;
}

export interface UpdateStateWire {
  current: string;
  latest: string;
  hasUpdate: boolean;
  downloadUrl: string | null;
  notes: string[];
  checkedAt: number;
  ok: boolean;
}

export interface SyncStateWire {
  /** Script IDs that have local changes not yet pushed to cloud. */
  dirtyScriptIds: string[];
  /** Pending delete tombstones not yet pushed. */
  pendingDeleteIds: string[];
  /** Whether cloud sync is available right now (auth + active license + network). */
  enabled: boolean;
  /** Reason it's disabled (UI shows this). */
  disabledReason: 'no_auth' | 'no_license' | null;
  /** Last successful push of anything (ms epoch). */
  lastSuccessAt: number | null;
  /** Last failure message (truncated). */
  lastFailure: { at: number; message: string } | null;
}

export interface SettingsWire {
  reportPlatforms: boolean;
  reportFailures: boolean;
  /** 是否启用 API replay 加速（已适配的平台速度快 5-10 倍，但平台反爬升级会失效）。
   *  关掉 = 全部走传统 click replay，慢但稳。默认 true 保留 0.2 行为，文案引导新用户关掉。 */
  apiReplayEnabled: boolean;
  /** 下载落点：Chrome 下载目录内的子文件夹路径（可多级，如 "数据/店1"）。
   *  空串 = 默认 "webxport"，行为与历史版本完全一致。
   *  🔴 chrome.downloads 只能在浏览器「下载内容位置」**里面**指定相对路径，做不到
   *  任意绝对路径——要换根位置只能去 Chrome 设置改「下载内容 → 位置」。 */
  downloadRoot: string;
}

/** Wire format of LicenseStatus (background/license.ts owns the impl). */
export type LicenseStatusWire =
  | { kind: 'unactivated' }
  | { kind: 'active'; tier: string; daysLeft: number; expiresAt: number | null; stale: boolean }
  | { kind: 'expired'; expiredAt: number | null }
  | { kind: 'invalid'; reason: string };

export interface StateQueryReply {
  recording: false | { name: string; stepCount: number };
  replay?: { script: Script; fromIndex: number };
}

export type AnyMessage =
  | ContentToBackground
  | BackgroundToContent
  | PopupToBackground
  | BackgroundToPopup;
