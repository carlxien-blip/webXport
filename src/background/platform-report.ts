// 脚本成功跑通时，匿名上报 domain 到 webxport.cn。
// 只传域名，不传 URL / 数据 / 用户身份。用户可在 popup 设置里关闭。
//
// 这一份数据驱动 landing page 的「社区跑通平台」清单——用户越多，列表越长。

const API_BASE = 'http://39.105.33.77:8080';
const SETTINGS_KEY = 'webxport.settings';
const REPORTED_DOMAINS_KEY = 'webxport.reportedDomains';

interface Settings {
  /** Default true. User can disable in popup. */
  reportPlatforms: boolean;
}

interface ReportedDomains {
  /** Set of domains we've already reported to the user via toast/notice.
   *  Server-side de-dup happens anyway; this is just to throttle UI notices. */
  notified: string[];
}

/** Call from runner after a successful run. Best-effort; never throws. */
export async function reportSuccessfulRun(targetUrl: string): Promise<{ firstTime: boolean; domain: string } | null> {
  const settings = await readSettings();
  if (!settings.reportPlatforms) return null;

  let domain: string;
  try {
    domain = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!domain) return null;

  // Fire-and-forget. We don't block the run on this.
  fetch(`${API_BASE}/api/platforms/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain }),
  }).catch(() => {
    // Network errors are expected (user offline, server down). Don't log
    // — would spam console for users on flaky networks.
  });

  // Track whether this is the first time we're reporting this domain locally,
  // so popup can show the "first time" notice exactly once per domain.
  const reported = await readReported();
  if (reported.notified.includes(domain)) {
    return { firstTime: false, domain };
  }
  await writeReported({ notified: [...reported.notified, domain] });
  return { firstTime: true, domain };
}

export async function readSettings(): Promise<Settings> {
  const out = await chrome.storage.local.get(SETTINGS_KEY);
  const s = out[SETTINGS_KEY] as Partial<Settings> | undefined;
  return { reportPlatforms: s?.reportPlatforms ?? true };
}

export async function setReportPlatforms(enabled: boolean): Promise<void> {
  const current = await readSettings();
  await chrome.storage.local.set({
    [SETTINGS_KEY]: { ...current, reportPlatforms: enabled },
  });
}

async function readReported(): Promise<ReportedDomains> {
  const out = await chrome.storage.local.get(REPORTED_DOMAINS_KEY);
  const r = out[REPORTED_DOMAINS_KEY] as Partial<ReportedDomains> | undefined;
  return { notified: r?.notified ?? [] };
}

async function writeReported(r: ReportedDomains): Promise<void> {
  await chrome.storage.local.set({ [REPORTED_DOMAINS_KEY]: r });
}
