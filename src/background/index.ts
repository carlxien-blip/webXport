import type {
  ContentToBackground,
  PopupToBackground,
  BackgroundToPopup,
  BackgroundToContent,
  StateQueryReply,
} from '../shared/messages';
import type { RecordingDraft, Script } from '../shared/types';
import {
  listScripts,
  getScript,
  upsertScript,
  deleteScript,
  upsertScriptSilent,
  deleteScriptSilent,
  restampOwnership,
  migrateOwnersV2,
} from './storage';
import { runScript, handleContentMessage, getActiveReplayForTab, getRunState, abortRun } from './runner';
import { initScheduler, syncAllAlarms, scheduleScript, unscheduleScript } from './scheduler';
import { initDownloads } from './downloads';
import { deliverToTab, broadcastStateRefresh } from './inject';
import { ensureMcpConnected, getMcpState } from './mcp-bridge';
import { getLicenseStatus } from './license';
import { installAuthListener, getAuth, logout, onAuthChange } from './auth';
import { initUpdateChecker, getUpdateState, runCheck } from './update-check';
import { pullAndMerge, flushQueue } from './cloud-sync';
import { getDirtyState, bootstrapDirtyIfNeeded } from './sync-queue';
import { readSettings, setReportPlatforms, setReportFailures, setApiReplayEnabled, pingUsageEvent } from './platform-report';
import { getProfile, setProfileLabel } from './profile';
import { startCapture, stopCapture, attachResponseBody, addChildTab, isRecordingRoot, getRootTabForChild } from './api-capture';
import { detectParams } from './api-params';
import { installLogBuffer } from './log-buffer';
import { initRulesLoader } from './rules-loader';

const DRAFT_KEY = 'webxport.draft';

installLogBuffer();
installAuthListener();
initUpdateChecker();
void initRulesLoader();
initScheduler();
initDownloads();
ensureMcpConnected();
// 每次 SW 启动（onInstalled / onStartup / spontaneous wake）写一次时间戳。
// 调度健康度面板用它判断"漏跑是不是因为 Chrome 当时没开"。chrome.storage.session
// SW 关掉就清，所以这条永远是 "本次 SW 周期的启动时间"。
void chrome.storage.session.set({ swStartedAt: Date.now() });
// On login: try to flush anything that was waiting on auth. On logout: ignored.
onAuthChange((kind) => {
  if (kind === 'login') void cloudPullSafely();
});
// Pull cloud scripts on SW startup. License gate inside; safe to call always.
void cloudPullSafely();
chrome.runtime.onInstalled.addListener(() => {
  void syncAllAlarms();
  ensureMcpConnected();
});
chrome.runtime.onStartup.addListener(() => {
  void syncAllAlarms();
  ensureMcpConnected();
});

// 跨 tab 录制支持：录制中的 root tab 通过 window.open / target=_blank 弹出新 tab
// 时（Shopee / 亚马逊广告 / 京东商家 常见模式），把新 tab 并入捕获。
// 必须 chrome.tabs.onCreated 来捕获——onCreated 比 webNavigation 早，能在
// 新 tab 首个 main_frame 请求触发前完成注册。
chrome.tabs.onCreated.addListener((newTab) => {
  const opener = newTab.openerTabId;
  const childId = newTab.id;
  if (opener === undefined || childId === undefined) return;
  if (!isRecordingRoot(opener)) return;
  addChildTab(opener, childId);
  // 翻 MAIN-world fetch-interceptor 的录制 flag——尽早注入，赶在新 tab
  // 的页面脚本发首个 fetch 之前。injectImmediately 是 MV3 文档明确说明的。
  chrome.scripting
    .executeScript({
      target: { tabId: childId, allFrames: true },
      world: 'MAIN',
      injectImmediately: true,
      func: () => {
        (window as unknown as { __webxport_recording?: boolean }).__webxport_recording = true;
      },
    })
    .catch((e) => {
      console.warn('[webxport] child-tab MAIN flag inject failed:', (e as Error).message);
    });
});

chrome.runtime.onMessage.addListener((msg: PopupToBackground | ContentToBackground, sender, sendResponse) => {
  if ('type' in msg && msg.type.startsWith('replay/')) {
    handleContentMessage(msg as ContentToBackground);
    sendResponse({ type: 'ok' } satisfies BackgroundToPopup);
    return false;
  }

  if (msg.type === 'rec/step') {
    const step = (msg as Extract<ContentToBackground, { type: 'rec/step' }>).step;
    // child tab 录到的 step 也属于同一份 draft——给它打个 originTabId 让 chain
    // 检测器知道这个 click 发生在哪个 tab，用于跨 tab 关联到对应 tab 里发的 fetch。
    if (sender.tab?.id !== undefined) {
      (step as { originTabId?: number }).originTabId = sender.tab.id;
    }
    queueAppendStep(step);
    sendResponse({ type: 'ok' } satisfies BackgroundToPopup);
    return false;
  }

  if (msg.type === 'rec/response-body') {
    const tabId = sender.tab?.id;
    if (tabId !== undefined) {
      const r = msg as Extract<ContentToBackground, { type: 'rec/response-body' }>;
      attachResponseBody(tabId, {
        url: r.url,
        method: r.method,
        startedAt: r.startedAt,
        status: r.status,
        bodyText: r.bodyText,
        bodyTruncated: r.bodyTruncated,
        bodyOmitted: r.bodyOmitted,
      });
    }
    sendResponse({ type: 'ok' } satisfies BackgroundToPopup);
    return false;
  }

  if (msg.type === 'state/query') {
    handleStateQuery(sender).then(sendResponse);
    return true;
  }

  handlePopupMessage(msg as PopupToBackground, sender)
    .then((reply) => sendResponse(reply))
    .catch((e) => sendResponse({ type: 'error', error: (e as Error).message } satisfies BackgroundToPopup));
  return true;
});

async function handleStateQuery(sender: chrome.runtime.MessageSender): Promise<StateQueryReply> {
  const session = await readDraftSession();
  const tabId = sender.tab?.id;

  // child tab 弹出的下载页面（拼多多 已生成报表 / Shopee 下载页）也算作录制中——
  // 否则它们的 recorder 不会显示橙色浮标也不监听 click，跨 tab 的下载按钮点击丢失。
  const inSession =
    session !== null &&
    tabId !== undefined &&
    (tabId === session.tabId || getRootTabForChild(tabId) === session.tabId);

  const recording: StateQueryReply['recording'] = inSession
    ? { name: session.draft.name, stepCount: session.draft.steps.length }
    : false;

  let replay: StateQueryReply['replay'];
  if (tabId !== undefined) {
    const r = getActiveReplayForTab(tabId);
    if (r) replay = r;
  }
  return { recording, replay };
}

let appendChain: Promise<void> = Promise.resolve();
function queueAppendStep(step: import('../shared/types').Step): void {
  appendChain = appendChain
    .then(() => appendStepToDraft(step))
    .catch((e) => console.error('[webxport] append step failed:', e));
}

async function handlePopupMessage(msg: PopupToBackground, _sender: chrome.runtime.MessageSender): Promise<BackgroundToPopup> {
  void ensureMcpConnected();
  switch (msg.type) {
    case 'rec/begin':
      return beginRecording(msg.tabId, msg.name);
    case 'rec/end':
      return endRecording();
    case 'rec/cancel':
      return cancelRecording();
    case 'rec/state':
      return readRecordingState();
    case 'script/list':
      return { type: 'script/list-result', scripts: await listScripts() };
    case 'script/get':
      return { type: 'script/get-result', script: await getScript(msg.id) };
    case 'script/update':
      await upsertScript(msg.script);
      if (msg.script.schedule.timeOfDay) {
        await scheduleScript(msg.script.id, msg.script.schedule.timeOfDay);
      } else {
        await unscheduleScript(msg.script.id);
      }
      return { type: 'ok' };
    case 'script/delete':
      await unscheduleScript(msg.id);
      await deleteScript(msg.id);
      return { type: 'ok' };
    case 'script/run': {
      const s = await getScript(msg.id);
      if (!s) return { type: 'error', error: '脚本不存在' };
      runScript(s).catch((e) => console.error('[webxport] run failed:', e));
      return { type: 'ok' };
    }
    case 'script/abort':
      await abortRun();
      return { type: 'ok' };
    case 'script/run-state':
      return { type: 'script/run-state-result', state: getRunState() };
    case 'license/get':
      return { type: 'license/result', status: await getLicenseStatus({ forceFresh: msg.forceFresh }) };
    case 'auth/get':
      return { type: 'auth/result', auth: await readAuthWire() };
    case 'auth/logout':
      await logout();
      return { type: 'auth/result', auth: null };
    case 'update/get':
      return { type: 'update/result', state: await getUpdateState() };
    case 'update/check':
      return { type: 'update/result', state: await runCheck() };
    case 'sync/get':
      return { type: 'sync/result', state: await readSyncWire() };
    case 'sync/flush':
      void flushQueue((id) => getScript(id));
      return { type: 'sync/result', state: await readSyncWire() };
    case 'profile/get':
      return { type: 'profile/result', profile: await getProfile() };
    case 'profile/set-label': {
      const before = await getProfile();
      await setProfileLabel(msg.label);
      const after = await getProfile();
      // 起名 / 改名 → 把原本属于我的脚本（无主 或 旧店名）重新盖成新店名；
      // 取消名 → 剥回无主。同步到 owner 字段，避免改完名旧脚本失配。
      if (before.id !== after.id) await restampOwnership(before.id, after.label);
      void syncAllAlarms();
      return { type: 'profile/result', profile: after };
    }
    case 'settings/get':
      return { type: 'settings/result', settings: await readSettings() };
    case 'settings/set':
      await setReportPlatforms(msg.settings.reportPlatforms);
      await setReportFailures(msg.settings.reportFailures);
      await setApiReplayEnabled(msg.settings.apiReplayEnabled);
      return { type: 'settings/result', settings: await readSettings() };
    case 'mcp/state':
      return { type: 'mcp/state-result', state: await getMcpState() };
  }
}

async function beginRecording(tabId: number, name: string): Promise<BackgroundToPopup> {
  const existing = await readDraft();
  if (existing) return { type: 'error', error: '已有录制进行中' };

  const tab = await chrome.tabs.get(tabId);
  const url = tab.url ?? '';
  if (!url || url.startsWith('chrome://') || url.startsWith('chrome-extension://')) {
    return { type: 'error', error: '不能在 chrome:// 页面录制' };
  }

  const draft: RecordingDraft = {
    scriptId: cryptoRandomId(),
    name,
    targetUrl: url,
    steps: [],
    startedAt: Date.now(),
  };
  await writeDraft(draft, tabId);
  startCapture(tabId);

  const startMsg: BackgroundToContent = { type: 'rec/start', name: draft.name, stepCount: 0 };
  try {
    await deliverToTab(tabId, startMsg);
  } catch (e) {
    stopCapture(tabId);
    await clearDraft();
    return { type: 'error', error: `无法连接到目标 tab：${(e as Error).message}` };
  }
  void broadcastStateRefresh(tabId);
  void pingUsageEvent('record_start', url); // 激活漏斗 ①：登录后有没有动手
  return { type: 'ok' };
}

async function endRecording(): Promise<BackgroundToPopup> {
  const session = await readDraftSession();
  if (!session) return { type: 'error', error: '当前没有录制' };

  try {
    await chrome.tabs.sendMessage(session.tabId, { type: 'rec/stop' } satisfies BackgroundToContent);
  } catch {
    // tab may have been closed; that's fine, we still save what we have
  }
  const captureResult = stopCapture(session.tabId);

  if (session.draft.steps.length === 0) {
    // Nothing to save — safe to clear draft and broadcast immediately.
    await clearDraft();
    void broadcastStateRefresh(session.tabId);
    return { type: 'error', error: '没有录到任何动作，已丢弃' };
  }

  const apiParams = captureResult.chains.length > 0 ? detectParams(captureResult.chains) : [];
  if (apiParams.length > 0) {
    console.log('[webxport] detected', apiParams.length, 'API params:', apiParams.map(p => `${p.name}=${p.sample}(${p.paths.length}x)`).join(', '));
  }
  const script: Script = {
    id: session.draft.scriptId,
    name: session.draft.name,
    targetUrl: session.draft.targetUrl,
    steps: session.draft.steps,
    archive: { folderName: session.draft.name },
    schedule: { timeOfDay: '' },
    createdAt: session.draft.startedAt,
    updatedAt: Date.now(),
    runs: [],
    apiChains: captureResult.chains.length > 0 ? captureResult.chains : undefined,
    apiParams: apiParams.length > 0 ? apiParams : undefined,
    _debugPosts: captureResult.requests
      .filter(r => r.method === 'POST')
      // 过掉 pdd 这类后台的 tracker / 字典翻译噪声——leon 是 pdd 文案 dict、
      // xg.pinduoduo.com 是埋点。一波就 10 条挤占诊断额度。
      .filter(r => !/\/merchant-web-service\/leon/i.test(r.url))
      .filter(r => !/^https?:\/\/xg\.pinduoduo\.com/i.test(r.url))
      .slice(0, 50)
      .map(r => ({
        url: r.url,
        startedAt: r.startedAt,
        status: r.responseStatus,
        contentType: r.responseContentType,
        bodySnippet: r.bodyText?.slice(0, 500),
        respSnippet: r.responseBodyText?.slice(0, 500),
        respOmitted: r.responseBodyOmitted,
      })),
  };
  // Persist FIRST. If upsertScript fails, draft stays — user can retry
  // (or in worst case, refresh-spawned bar means they hit 完成 again).
  await upsertScript(script);
  void pingUsageEvent('script_saved', script.targetUrl); // 激活漏斗 ②：录到一半会不会放弃
  // Only after script is durably stored do we clear the draft. clearDraft
  // BEFORE broadcastStateRefresh — same race protection as before.
  await clearDraft();
  void broadcastStateRefresh(session.tabId);
  return { type: 'ok' };
}

async function cancelRecording(): Promise<BackgroundToPopup> {
  const session = await readDraftSession();
  if (!session) return { type: 'ok' };
  try {
    await chrome.tabs.sendMessage(session.tabId, { type: 'rec/stop' } satisfies BackgroundToContent);
  } catch {}
  stopCapture(session.tabId);
  // Same ordering rule as endRecording — clear first so state/query races
  // can't re-spawn the recording bar.
  await clearDraft();
  void broadcastStateRefresh(session.tabId);
  return { type: 'ok' };
}

async function readRecordingState(): Promise<BackgroundToPopup> {
  const session = await readDraftSession();
  if (!session) return { type: 'rec/state-result', recording: false };
  return {
    type: 'rec/state-result',
    recording: true,
    tabId: session.tabId,
    stepCount: session.draft.steps.length,
    name: session.draft.name,
  };
}

async function appendStepToDraft(step: import('../shared/types').Step): Promise<void> {
  const session = await readDraftSession();
  if (!session) return;
  session.draft.steps.push(step);
  await writeDraft(session.draft, session.tabId);
  chrome.tabs
    .sendMessage(session.tabId, { type: 'rec/step-count', count: session.draft.steps.length } satisfies BackgroundToContent)
    .catch(() => {});
}

interface DraftSession {
  draft: RecordingDraft;
  tabId: number;
}

async function readDraft(): Promise<RecordingDraft | null> {
  const session = await readDraftSession();
  return session?.draft ?? null;
}

async function readDraftSession(): Promise<DraftSession | null> {
  const out = await chrome.storage.session.get(DRAFT_KEY);
  return (out[DRAFT_KEY] as DraftSession | undefined) ?? null;
}

async function writeDraft(draft: RecordingDraft, tabId: number): Promise<void> {
  await chrome.storage.session.set({ [DRAFT_KEY]: { draft, tabId } satisfies DraftSession });
}

async function clearDraft(): Promise<void> {
  await chrome.storage.session.remove(DRAFT_KEY);
}

function cryptoRandomId(): string {
  return crypto.randomUUID();
}

async function readAuthWire() {
  const a = await getAuth();
  if (!a) return null;
  return { email: a.email, name: a.name, loggedInAt: a.loggedInAt };
}

async function readSyncWire() {
  const state = await getDirtyState();
  const auth = await getAuth();
  const license = await getLicenseStatus();
  let disabledReason: 'no_auth' | 'no_license' | null = null;
  if (!auth) disabledReason = 'no_auth';
  else if (license.kind !== 'active') disabledReason = 'no_license';
  return {
    dirtyScriptIds: state.scriptIds,
    pendingDeleteIds: state.pendingDeletes.map((d) => d.id),
    enabled: disabledReason === null,
    disabledReason,
    lastSuccessAt: state.lastSuccessAt,
    lastFailure: state.lastFailure,
  };
}

/** Best-effort cloud pull + push of dirty queue. Called on SW startup;
 *  failures (no auth, license expired, network down) are silent — but the
 *  dirty queue keeps anything that didn't push, so next run can retry. */
async function cloudPullSafely(): Promise<void> {
  try {
    // One-time bootstrap: if user is upgrading from a build without sync
    // tracking, mark all their existing local scripts as dirty so this
    // run's flushQueue will push them to cloud.
    const allScripts = await listScripts();
    await bootstrapDirtyIfNeeded(allScripts.map((s) => s.id));

    const result = await pullAndMerge(
      () => listScripts(),
      (s) => upsertScriptSilent(s),
      (id) => deleteScriptSilent(id),
    );
    if (result) {
      console.log(`[cloud-sync] pulled=${result.pulled} deleted=${result.deleted} skipped=${result.skipped}`);
      chrome.tabs.query({}).then((tabs) => {
        for (const t of tabs) {
          if (t.id) broadcastStateRefresh(t.id).catch(() => {});
        }
      });
    }
    // profile opt-in 迁移：每次 pull 后都跑（幂等）。不能用一次性标记——首次启动
    // 若还没登录，pull 是空的、迁移在 0 脚本上跑完就被标记完成；之后登录、脚本
    // 带旧的 Profile-xxxx 归属同步下来，就再也不会被剥成无主，旧 mcp-server 会把
    // 它们全过滤掉。migrateOwnersV2 对已清理过的脚本是 no-op，重复跑无副作用。
    const cleaned = await migrateOwnersV2();
    if (cleaned > 0) console.log(`[cloud-sync] profile-v2 migration: cleaned ${cleaned} stale owner stamps`);
    if (await maybeRestoreProfileName()) {
      // 恢复了店名 → 补一次广播。pull 后那次广播在恢复之前发的，否则已打开的 popup 要等下次刷新才显示店名
      chrome.tabs.query({}).then((tabs) => {
        for (const t of tabs) {
          if (t.id) broadcastStateRefresh(t.id).catch(() => {});
        }
      });
    }
    // After pull, also push anything we owe to the server. If pull was no-op
    // (no auth/license), flushQueue is also no-op.
    const flushed = await flushQueue((id) => getScript(id));
    if (flushed && (flushed.pushed > 0 || flushed.deleted > 0 || flushed.failed > 0)) {
      console.log(`[cloud-sync] flushed: pushed=${flushed.pushed} deleted=${flushed.deleted} failed=${flushed.failed}`);
    }
  } catch (e) {
    console.warn('[cloud-sync] pull/flush failed (ignored):', e);
  }
}

/** 换设备 / 重装后店名会丢（profile.label 存在 storage、清空就没了）。但云端同步回来的
 *  脚本还挂着旧店名。若当前这个 Chrome 未命名、且同步回来的脚本只有「一个」店名 —— 说明
 *  这是单店用户换了设备 —— 自动把店名恢复回去，用户不用重新输（消掉「店名=身份钥匙」的换设备坑）。
 *  多店（≥2 个店名）不自动恢复：用户在这台 Chrome 登的是哪家店只有他自己知道，让他自己设。
 *  用 profile.ts 的 setProfileLabel（不 restamp）—— 脚本归属本来就对，只是把本机身份对回去。
 *  返回是否真的恢复了（调用方据此决定要不要补一次 UI 广播）。 */
async function maybeRestoreProfileName(): Promise<boolean> {
  const profile = await getProfile();
  if (profile.id !== '') return false; // 已命名 → 尊重用户的选择，不动
  const scripts = await listScripts();
  const labels = new Set(
    scripts.map((s) => s.ownerProfileLabel).filter((l): l is string => !!l)
  );
  if (labels.size !== 1) return false;
  await setProfileLabel([...labels][0]);
  console.log(`[cloud-sync] 从云端自动恢复店名: ${[...labels][0]}`);
  return true;
}
