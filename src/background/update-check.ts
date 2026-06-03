// 升级检查。每 6 小时拉一次 webxport.cn/extension-version.json，
// 比对当前 manifest 版本，结果存 chrome.storage.local。popup 打开时
// 读这个状态决定要不要显示「有新版本」横幅。
//
// 没有 Chrome Web Store 的自动更新，这是退而求其次的方案：用户至少
// 知道有新版，知道去哪下。

import { URLS, ALLOWED_DOWNLOAD_URL } from '../shared/api-base';

const VERSION_URL = URLS.versionJson;
const STATE_KEY = 'webxport.update.state';
const ALARM_NAME = 'webxport.update.check';
const CHECK_INTERVAL_MIN = 360; // 6h

interface RemoteVersion {
  latest: string;
  downloadUrl: string;
  changelog: { version: string; releasedAt: string; notes: string[] }[];
}

export interface UpdateState {
  /** 本地当前版本（manifest.version） */
  current: string;
  /** 服务器告知的最新版本，可能等于 current（即无更新） */
  latest: string;
  /** 是否真有新版（latest > current） */
  hasUpdate: boolean;
  /** 仅当 hasUpdate=true 时填充 */
  downloadUrl: string | null;
  notes: string[];
  /** 上次检查时间 ms epoch；失败时是上次失败时间 */
  checkedAt: number;
  /** 上次检查是否成功；用于决定下次 alarm 触发时要不要立刻重试 */
  ok: boolean;
}

export function initUpdateChecker(): void {
  void runCheck();
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: CHECK_INTERVAL_MIN });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM_NAME) void runCheck();
  });
}

export async function getUpdateState(): Promise<UpdateState | null> {
  const out = await chrome.storage.local.get(STATE_KEY);
  return (out[STATE_KEY] as UpdateState | undefined) ?? null;
}

/** 立即触发一次检查。popup 打开时调一次，避免依赖 alarm 滞后。 */
export async function runCheck(): Promise<UpdateState> {
  const current = chrome.runtime.getManifest().version;
  try {
    const res = await fetch(VERSION_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as RemoteVersion;
    if (data.downloadUrl && !ALLOWED_DOWNLOAD_URL.test(data.downloadUrl)) {
      throw new Error(`downloadUrl rejected by allowlist: ${data.downloadUrl}`);
    }
    const hasUpdate = semverGt(data.latest, current);
    const latestEntry = data.changelog.find((c) => c.version === data.latest);
    const state: UpdateState = {
      current,
      latest: data.latest,
      hasUpdate,
      downloadUrl: hasUpdate ? data.downloadUrl : null,
      notes: latestEntry?.notes ?? [],
      checkedAt: Date.now(),
      ok: true,
    };
    await chrome.storage.local.set({ [STATE_KEY]: state });
    return state;
  } catch (e) {
    console.warn('[update-check] failed:', (e as Error).message);
    const prev = await getUpdateState();
    const state: UpdateState = {
      current,
      latest: prev?.latest ?? current,
      hasUpdate: prev?.hasUpdate ?? false,
      downloadUrl: prev?.downloadUrl ?? null,
      notes: prev?.notes ?? [],
      checkedAt: Date.now(),
      ok: false,
    };
    await chrome.storage.local.set({ [STATE_KEY]: state });
    return state;
  }
}

/** semver-ish 比较，只处理 `MAJOR.MINOR.PATCH` 形式。a > b ? */
function semverGt(a: string, b: string): boolean {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const av = pa[i] ?? 0;
    const bv = pb[i] ?? 0;
    if (av !== bv) return av > bv;
  }
  return false;
}
