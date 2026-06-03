import type {
  PopupToBackground,
  BackgroundToPopup,
  RunState,
  LicenseStatusWire,
  SettingsWire,
  AuthWire,
  UpdateStateWire,
  SyncStateWire,
  ProfileWire,
} from '../shared/messages';
import type { Script } from '../shared/types';

async function send<R extends BackgroundToPopup>(msg: PopupToBackground): Promise<R> {
  const reply = (await chrome.runtime.sendMessage(msg)) as R | null | undefined;
  if (!reply) {
    // service worker 死了 / 老 SW 不认识新消息 / 处理器忘了 sendResponse
    throw new Error(`后台无响应（${msg.type}）— 请去 chrome://extensions/ 点扩展的「Service worker」终止再刷新一次`);
  }
  if (reply.type === 'error') throw new Error(reply.error);
  return reply;
}

export async function listScripts(): Promise<Script[]> {
  const r = await send<Extract<BackgroundToPopup, { type: 'script/list-result' }>>({ type: 'script/list' });
  return r.scripts;
}

export async function updateScript(script: Script): Promise<void> {
  await send({ type: 'script/update', script });
}

export async function deleteScript(id: string): Promise<void> {
  await send({ type: 'script/delete', id });
}

export async function runScript(id: string): Promise<void> {
  await send({ type: 'script/run', id });
}

export async function getMcpState(): Promise<import('../shared/messages').McpStateWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'mcp/state-result' }>>({ type: 'mcp/state' });
  return r.state;
}

export async function abortScript(): Promise<void> {
  await send({ type: 'script/abort' });
}

export async function getRunState(): Promise<RunState> {
  const r = await send<Extract<BackgroundToPopup, { type: 'script/run-state-result' }>>({ type: 'script/run-state' });
  return r.state;
}

export interface RecordingState {
  recording: boolean;
  tabId?: number;
  stepCount?: number;
  name?: string;
}

export async function getRecordingState(): Promise<RecordingState> {
  const r = await send<Extract<BackgroundToPopup, { type: 'rec/state-result' }>>({ type: 'rec/state' });
  return { recording: r.recording, tabId: r.tabId, stepCount: r.stepCount, name: r.name };
}

export async function beginRecording(tabId: number, name: string): Promise<void> {
  await send({ type: 'rec/begin', tabId, name });
}

export async function endRecording(): Promise<void> {
  await send({ type: 'rec/end' });
}

export async function cancelRecording(): Promise<void> {
  await send({ type: 'rec/cancel' });
}

export async function getActiveTabId(): Promise<number | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0]?.id ?? null;
}

export async function getLicense(opts?: { forceFresh?: boolean }): Promise<LicenseStatusWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'license/result' }>>({ type: 'license/get', forceFresh: opts?.forceFresh });
  return r.status;
}

export async function getAuth(): Promise<AuthWire | null> {
  const r = await send<Extract<BackgroundToPopup, { type: 'auth/result' }>>({ type: 'auth/get' });
  return r.auth;
}

export async function logout(): Promise<AuthWire | null> {
  const r = await send<Extract<BackgroundToPopup, { type: 'auth/result' }>>({ type: 'auth/logout' });
  return r.auth;
}

export async function getUpdate(): Promise<UpdateStateWire | null> {
  const r = await send<Extract<BackgroundToPopup, { type: 'update/result' }>>({ type: 'update/get' });
  return r.state;
}

export async function checkUpdate(): Promise<UpdateStateWire | null> {
  const r = await send<Extract<BackgroundToPopup, { type: 'update/result' }>>({ type: 'update/check' });
  return r.state;
}

export async function getSyncState(): Promise<SyncStateWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'sync/result' }>>({ type: 'sync/get' });
  return r.state;
}

export async function flushSync(): Promise<SyncStateWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'sync/result' }>>({ type: 'sync/flush' });
  return r.state;
}

export async function getProfile(): Promise<ProfileWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'profile/result' }>>({ type: 'profile/get' });
  return r.profile;
}

export async function setProfileLabel(label: string): Promise<ProfileWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'profile/result' }>>({ type: 'profile/set-label', label });
  return r.profile;
}

export async function getSettings(): Promise<SettingsWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'settings/result' }>>({ type: 'settings/get' });
  return r.settings;
}

export async function setSettings(settings: SettingsWire): Promise<SettingsWire> {
  const r = await send<Extract<BackgroundToPopup, { type: 'settings/result' }>>({ type: 'settings/set', settings });
  return r.settings;
}
