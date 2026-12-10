import { useEffect, useRef, useState } from 'react';
import type { Script, RunResult, ApiChain, ApiParam, CapturedRequest, Step, SelectorBundle } from '../shared/types';
import { diagnoseScript } from './diagnose';
import { detectMissedFires, formatExpectedTime, explainReason, type MissedFire } from '../shared/schedule-health';
import { computeHealth, suggestFix, diagnosticNotice, type ScriptHealth } from '../shared/script-health';
import { computeDateMode, dateModeLabel } from '../shared/date-mode';
import { isReadTableScript, isReadTableRun } from '../shared/read-table';
import { isFrozenUrlErrorText } from '../shared/frozen-url';
import { decideRunClick } from '../shared/run-gate';
import { willRunApi, loadApiRoutingFromStorage } from '../shared/api-verified-hosts';
import { sanitizeDownloadRoot } from '../shared/download-root';
import { matchRecipe, supportText, timingText, RECIPES_COLLECTED_NOTE, type RecipeHit } from '../shared/recipes';
import { FIRST_RECORD_DONE_KEY } from '../shared/onboarding';
import { PRICING_SUMMARY, MONTHLY_LABEL, LIFETIME_PRICE } from '../shared/pricing';
import { resolveExpression } from '../background/api-params';
import type { McpStateWire } from '../shared/messages';
import type { RunState, LicenseStatusWire, SettingsWire, AuthWire, UpdateStateWire, SyncStateWire, ProfileWire } from '../shared/messages';
import {
  listScripts,
  deleteScript,
  runScript,
  updateScript,
  getRecordingState,
  beginRecording,
  endRecording,
  cancelRecording,
  getActiveTabId,
  abortScript,
  getRunState,
  getLicense,
  getAuth,
  logout,
  getUpdate,
  checkUpdate,
  getSyncState,
  flushSync,
  getSettings,
  setSettings,
  getProfile,
  setProfileLabel,
  getMcpState,
  type RecordingState,
} from './api';
import { URLS, ALLOWED_DOWNLOAD_URL } from '../shared/api-base';
import { getOrCreateDeviceId } from '../background/device-id';
import { buildAiPrompt } from './ai-prompt';

/** 打开 webxport.cn/extension-login，把 ext_id 和 device_id 都带过去。
 *  device_id 是浏览器装机后第一次打开 popup 时生成的稳定随机串——后端用它精确
 *  数「真实设备数」，避免 popup 反复点登录刷出一堆 token 行。 */
async function openLoginPage(): Promise<void> {
  const deviceId = await getOrCreateDeviceId();
  const url = `${URLS.login}?ext_id=${chrome.runtime.id}&device_id=${encodeURIComponent(deviceId)}`;
  chrome.tabs.create({ url });
}

type View =
  | { kind: 'home' }
  | { kind: 'detail'; scriptId: string };

const DISMISSED_MISSED_KEY = 'webxport.popup.dismissedMissed';

export function App() {
  const [view, setView] = useState<View>({ kind: 'home' });
  const [scripts, setScripts] = useState<Script[]>([]);
  const [rec, setRec] = useState<RecordingState>({ recording: false });
  const [run, setRun] = useState<RunState>({ running: false });
  const [lastRunFlash, setLastRunFlash] = useState<{ scriptName: string; status: 'success' | 'failed' | 'aborted'; error?: string; files: number; at: number } | null>(null);
  const [missedFires, setMissedFires] = useState<MissedFire[]>([]);
  // 持久化在 chrome.storage.local，popup 关掉再开「全部忽略」过的项不再弹。
  // 老条目自然过期：missedFires 窗口只看过去 3 天，3 天前 dismiss 过的 key
  // 也不会再出现在 missedFires，filter 时直接被忽略，不需要主动 GC。
  const [dismissedMissed, _setDismissedMissed] = useState<Set<string>>(new Set());
  const setDismissedMissed: typeof _setDismissedMissed = (updater) => {
    _setDismissedMissed(prev => {
      const next = typeof updater === 'function' ? (updater as (p: Set<string>) => Set<string>)(prev) : updater;
      void chrome.storage.local.set({ [DISMISSED_MISSED_KEY]: Array.from(next) });
      return next;
    });
  };
  const [mcpState, setMcpState] = useState<McpStateWire | null>(null);
  const [license, setLicense] = useState<LicenseStatusWire | null>(null);
  const [auth, setAuth] = useState<AuthWire | null>(null);
  const [update, setUpdate] = useState<UpdateStateWire | null>(null);
  const [sync, setSync] = useState<SyncStateWire | null>(null);
  const [settings, setSettingsState] = useState<SettingsWire | null>(null);
  const [profile, setProfile] = useState<ProfileWire | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 加载超时——首次 license 拉取一直没结果时显示重试按钮，避免 popup 永远卡在
  // 「加载中...」。`retryNonce` 每次重试 +1 触发计时器重启；`stalled` true 时显示墙。
  // 🔴 12 秒 > license.ts 那边的 8 秒 fetch 超时：网络挂起时让**真实状态**先到
  //   （超时按不可达 → 走缓存/宽限），墙只在真的连状态都拿不到时才露面。
  //   以前是 5 秒，比 fetch 超时还短，于是一次网络卡顿就弹「服务器可能维护中」。
  const [stalled, setStalled] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  useEffect(() => {
    setStalled(false);
    const t = setTimeout(() => setStalled(true), 12_000);
    return () => clearTimeout(t);
  }, [retryNonce]);
  useEffect(() => {
    if (license !== null) setStalled(false);
  }, [license]);

  // setInterval mount 时只捕获一次闭包——state 全是初始值。用 ref 持续指向最新值，
  // 让 setInterval 跑的回调能读到真正最新的 run。
  const runRef = useRef<RunState>(run);
  useEffect(() => { runRef.current = run; }, [run]);

  // Hot refresh：用户当下能看到变化的状态——run / recording。每 1.5s 一次。
  const refreshHot = async () => {
    try {
      const [r, rs] = await Promise.all([getRecordingState(), getRunState()]);
      // 检测"刚跑完一次"——needs scripts list, but we don't pull fresh here;
      // warm 把 scripts 拉了，hot 这里仅做 transition 检测，flash 详情由 warm 路径填
      const prevRun = runRef.current;
      const wasRunning = prevRun.running ? prevRun.scriptId : null;
      if (wasRunning && !rs.running) {
        // 用上一次 hot 拿到的 scripts 找——hot 不重拉 scripts 省网络
        setScripts(curr => {
          const sc = curr.find(x => x.id === wasRunning);
          const r0 = sc?.runs?.[0];
          if (r0 && Date.now() - r0.endedAt < 5_000) {
            setLastRunFlash({
              scriptName: sc!.name,
              status: r0.status,
              error: r0.error,
              files: r0.downloadedFiles.length,
              at: Date.now(),
            });
          }
          return curr;
        });
      }
      setRec(r);
      setRun(rs);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Warm refresh：大部分静态数据，每 5s 一次。包含 scripts（含 runs[] 用于 flash 详情查询）。
  const refreshWarm = async () => {
    try {
      const [s, lc, au, up, sy, st, pr] = await Promise.all([
        listScripts(), getLicense(), getAuth(), getUpdate(), getSyncState(), getSettings(), getProfile(),
      ]);
      setScripts(s);
      setLicense(lc);
      setAuth(au);
      setUpdate(up);
      setSync(sy);
      setSettingsState(st);
      setProfile(pr);

      // 调度健康度 + MCP 状态——只依赖 scripts，warm tier 一起算
      const sess = await chrome.storage.session.get('swStartedAt');
      const swStart = (sess.swStartedAt as number | undefined) ?? null;
      setMissedFires(detectMissedFires(s, swStart));
      try { setMcpState(await getMcpState()); } catch {}
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // 用户主动操作（logout / abort / endRecording 等）后调——同时刷 hot + warm
  const refresh = async () => { await Promise.all([refreshHot(), refreshWarm()]); };

  // flash 10s 后自动消失
  useEffect(() => {
    if (!lastRunFlash) return;
    const t = setTimeout(() => setLastRunFlash(null), 10_000);
    return () => clearTimeout(t);
  }, [lastRunFlash]);

  // 启动时把上次 dismiss 过的 missedFire keys 从 storage 读回来
  useEffect(() => {
    chrome.storage.local.get(DISMISSED_MISSED_KEY).then(stored => {
      const arr = stored[DISMISSED_MISSED_KEY];
      if (Array.isArray(arr)) {
        _setDismissedMissed(new Set(arr.filter(k => typeof k === 'string')));
      }
    }).catch(() => { /* ignore */ });
  }, []);

  useEffect(() => {
    void loadApiRoutingFromStorage(); // 读缓存的"哪些平台默认走 API"名单，门控日期显示
    void refreshHot();
    void refreshWarm();
    // license 两步走（stale-while-revalidate，2026-08-10 改）：
    //  ① 先拿缓存里的状态渲染——**不打网络**，所以网络卡住时 popup 照样能用，
    //     不会再干等到超时墙（那句「服务器可能临时维护中」害惨过人）。
    //     `prev ?? l` 只填空不覆盖：万一 forceFresh 先回来，别被缓存值盖回旧的。
    //  ② 再跳缓存打服务器刷新，回来自动重渲。**付费闸的及时性靠这步保住**：
    //     Carl 手动开通后，用户关掉重开 popup，缓存里还是「未激活」→ 先渲染锁屏，
    //     ②几百毫秒后回来 setLicense → 自动变成已激活；再加下面那个 15 秒轮询，
    //     popup 一直开着也能自己解锁。
    void getLicense().then((l) => setLicense((prev) => prev ?? l)).catch(() => { /* ignore */ });
    void getLicense({ forceFresh: true }).then(setLicense).catch(() => { /* ignore */ });
    const hot = setInterval(refreshHot, 1500);
    const warm = setInterval(refreshWarm, 5000);
    void checkUpdate().then((u) => setUpdate(u)).catch(() => {});
    void flushSync().then((sy) => setSync(sy)).catch(() => {});
    return () => { clearInterval(hot); clearInterval(warm); };
  }, []);

  // v0.3.2: 锁屏状态下加速 license 重验（每 15s 强制跳缓存打服务器）——
  // 让用户付完款后 15s 内自动解锁，不必等 6h 缓存过期再开 popup。
  // license=active 时不跑（避免对正常用户每 15s 多打一次服务器）。
  useEffect(() => {
    if (!license || license.kind === 'active') return;
    const tick = async () => {
      try {
        const fresh = await getLicense({ forceFresh: true });
        setLicense(fresh);
      } catch {
        // 网络挂，下次 tick 再试——别打扰 UI
      }
    };
    const interval = setInterval(tick, 15_000);
    return () => clearInterval(interval);
  }, [license?.kind]);

  // ─── v0.3.2 license wall ───
  // 不登录 / 试用过期 / 验证失败 → 锁掉整个 popup，只剩对应行动按钮。
  // 「免费版」概念在 v0.3.2 取消了——所有用户必须登录 + 7 天试用，之后按两档开通
  // （价格文案唯一家 = shared/pricing.ts，人读的 canon = docs/scope.md 付费墙节）。
  if (license === null) {
    if (stalled) {
      return (
        <div className="p-3 flex flex-col gap-3">
          <Header />
          <NetworkErrorWall
            onRetry={() => {
              void refreshWarm();
              setRetryNonce(n => n + 1);
            }}
          />
        </div>
      );
    }
    return (
      <div className="p-3 flex flex-col gap-3">
        <Header />
        <div className="text-xs text-neutral-400 text-center py-12">加载中...</div>
      </div>
    );
  }
  if (!auth || license.kind === 'unactivated') {
    return (
      <div className="p-3 flex flex-col gap-3">
        <Header />
        <LoginWall
          onLogin={() => {
            void openLoginPage();
          }}
        />
      </div>
    );
  }
  if (license.kind === 'expired') {
    return (
      <div className="p-3 flex flex-col gap-3">
        <Header />
        <TrialExpiredWall
          email={auth.email}
          hasSchedules={scripts.some(s => !!s.schedule.timeOfDay)}
          onPurchase={() => chrome.tabs.create({ url: URLS.purchase })}
          onLogout={async () => {
            await logout();
            await refresh();
          }}
        />
      </div>
    );
  }
  if (license.kind === 'invalid') {
    // 「连不上服务器」和「登录失效」是两回事，别都顶着「登录验证失败」的标题
    // 说事：新用户刚登录、缓存还没建起来时撞上网络挂起，走的就是这条 —— 分销
    // 铺开后第一次打开就看到「登录验证失败」，人只会觉得这产品坏了。连不上一律
    // 走网络墙（重试按钮 + 导出照常跑那句），重新登录留给真的登录失效。
    if (license.reason.includes('无法连接服务器')) {
      return (
        <div className="p-3 flex flex-col gap-3">
          <Header />
          <NetworkErrorWall
            onRetry={() => {
              void refreshWarm();
              setRetryNonce(n => n + 1);
            }}
          />
        </div>
      );
    }
    return (
      <div className="p-3 flex flex-col gap-3">
        <Header />
        <InvalidLicenseWall
          reason={license.reason}
          onRelogin={() => {
            void openLoginPage();
          }}
        />
      </div>
    );
  }

  return (
    <div className="p-3 flex flex-col gap-3">
      <Header />
      <UpdateBanner state={update} />
      <SyncBanner state={sync} />
      <OnboardingCard
        auth={!!auth}
        scriptCount={scripts.length}
        recording={rec.recording !== false}
        mcpState={mcpState}
      />
      <AccountBar
        auth={auth}
        license={license}
        onLogin={() => {
          void openLoginPage();
        }}
        onLogout={async () => {
          const pending = (sync?.dirtyScriptIds.length ?? 0) + (sync?.pendingDeleteIds.length ?? 0);
          if (pending > 0) {
            const choice = confirm(
              `还有 ${pending} 个本地修改没上云。\n\n` +
              `继续退出 → 这些脚本只留在本机；如果换设备就丢了。\n` +
              `取消 → popup 首页点「📤 导出全部」备份后再退。\n\n` +
              `要继续退出登录吗？`
            );
            if (!choice) return;
          }
          await logout();
          await refresh();
        }}
      />
      <ProfileBar
        profile={profile}
        knownStores={[...new Set(scripts.map((s) => s.ownerProfileLabel).filter((l): l is string => !!l))]}
        onRename={async (label) => {
          const updated = await setProfileLabel(label);
          setProfile(updated);
          // 起名 / 取消名会重盖脚本归属，刷新列表反映新的 owner 标签
          await refresh();
        }}
      />
      <SettingsBar
        settings={settings}
        onChange={async (next) => {
          const updated = await setSettings(next);
          setSettingsState(updated);
        }}
      />
      {error && <ErrorBar message={error} onClose={() => setError(null)} />}

      {run.running && (
        <RunningBanner
          state={run}
          onAbort={async () => {
            try { await abortScript(); await refresh(); }
            catch (e) { setError((e as Error).message); }
          }}
        />
      )}

      {lastRunFlash && !run.running && (
        <LastRunFlash flash={lastRunFlash} onDismiss={() => setLastRunFlash(null)} />
      )}

      <McpVersionMismatchBanner mcpState={mcpState} />

      <ScheduleHealthBanner
        missed={missedFires.filter(m => !dismissedMissed.has(missedKey(m)))}
        onDismissOne={(m) => setDismissedMissed(prev => new Set(prev).add(missedKey(m)))}
        onDismissAll={() => setDismissedMissed(new Set(missedFires.map(missedKey)))}
        onOpenScript={(scriptId) => setView({ kind: 'detail', scriptId })}
      />
      {rec.recording && (
        <RecordingBar
          rec={rec}
          onStop={async () => {
            try { await endRecording(); await refresh(); }
            catch (e) { setError((e as Error).message); }
          }}
          onCancel={async () => {
            await cancelRecording();
            await refresh();
          }}
        />
      )}

      {!rec.recording && view.kind === 'home' && (
        <HomeView
          scripts={scripts}
          dirtyIds={new Set(sync?.dirtyScriptIds ?? [])}
          profile={profile}
          onStartRecording={async (name, store) => {
            try {
              const tabId = await getActiveTabId();
              if (tabId == null) throw new Error('找不到当前 tab');
              // 店名变了才设——setProfileLabel 会把本店原有脚本重盖归属，
              // 没变就别瞎触发 restamp。这样录的脚本归到这家店。
              if (store && store !== (profile?.label ?? '')) {
                await setProfileLabel(store);
              }
              await beginRecording(tabId, name);
              window.close();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          onOpen={(id) => setView({ kind: 'detail', scriptId: id })}
          onSwitchStore={async (label) => {
            // 进入某店 = 把这台 Chrome 认成那家店。仅在「未命名」时由选择页调用——
            // 从未命名认领只会收无主脚本，不会动已归属的别店脚本，安全。
            try {
              const updated = await setProfileLabel(label);
              setProfile(updated);
              await refresh();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          onImportScripts={async (incoming) => {
            for (const s of incoming) {
              await updateScript({ ...s, updatedAt: Date.now() });
            }
            await refresh();
          }}
        />
      )}

      {view.kind === 'detail' && (
        <DetailView
          scriptId={view.scriptId}
          scripts={scripts}
          reportingOn={settings?.reportFailures ?? true}
          apiReplayEnabled={settings?.apiReplayEnabled ?? true}
          downloadRoot={sanitizeDownloadRoot(settings?.downloadRoot)}
          onBack={() => setView({ kind: 'home' })}
          onSave={async (s) => {
            try { await updateScript(s); await refresh(); }
            catch (e) { setError((e as Error).message); }
          }}
          onRun={async (id) => {
            try {
              // 跨 Profile 警告：脚本归属和当前 Profile 不一样时，cookie 几乎肯定
              // 不对（每店一个 Profile 是设计前提）。不强拦——有人就是想跨 Profile
              // 跑相同 UI 的脚本——但默认拦一下避免拉错店数据。
              const target = scripts.find((s) => s.id === id);
              if (target?.ownerProfileId && profile?.id && target.ownerProfileId !== profile.id) {
                const ok = confirm(
                  `这个脚本是在「${target.ownerProfileLabel ?? '别的店'}」录的，\n` +
                  `当前店铺是「${profile.label}」。\n\n` +
                  `cookie / 登录店铺很可能不一样，跑出来可能是错的店或者直接失败。\n\n` +
                  `还是要跑吗？`
                );
                if (!ok) return;
              }
              // 已经有任务在跑：以前这里会被后台的「已有任务在运行」静默吞掉，用户
              // 看着不动、以为坏了，跑去反复点运行、最后手动中止（生产实证）。
              // 现在排队，但先把情况说清楚让用户自己拍——判定 + 话术在
              // shared/run-gate.ts（撞别的脚本 vs 撞它自己是两回事，有单测锁）。
              const gate = decideRunClick(run, id);
              if (gate.kind === 'confirm' && !confirm(gate.message)) return;
              await runScript(id);
            } catch (e) { setError((e as Error).message); }
          }}
          onDelete={async (id) => {
            try {
              await deleteScript(id);
              setView({ kind: 'home' });
              await refresh();
            } catch (e) { setError((e as Error).message); }
          }}
        />
      )}
    </div>
  );
}

function Header() {
  return (
    <div className="flex items-center justify-between border-b pb-2">
      <h1 className="text-base font-semibold">webXport</h1>
      <span className="text-xs text-neutral-500">已登录浏览器中的录制重放</span>
    </div>
  );
}

function AccountBar({
  auth,
  license,
  onLogin,
  onLogout,
}: {
  auth: AuthWire | null;
  license: LicenseStatusWire | null;
  onLogin: () => void;
  onLogout: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);

  const tone = !auth ? 'neutral'
    : license?.kind === 'active' ? 'active'
      : 'expired';
  const colorMap = {
    active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    expired: 'bg-red-50 text-red-700 border-red-200',
    neutral: 'bg-neutral-50 text-neutral-600 border-neutral-200',
  };

  return (
    <div className={`border rounded text-xs ${colorMap[tone]}`}>
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-2 py-1 flex items-center gap-2"
      >
        <span className="flex-1 text-left">{summary(auth, license)}</span>
        <span className="opacity-60">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && (
        <div className="px-2 pb-2 flex flex-col gap-2 border-t border-current/20 pt-2">
          {!auth && (
            <>
              <div className="text-neutral-600">登录后即可让 AI agent 通过 MCP 调用你的脚本，并在多设备间同步。</div>
              <button
                onClick={onLogin}
                className="px-2 py-1 rounded bg-blue-600 text-white"
              >
                打开 webxport.cn 登录
              </button>
            </>
          )}
          {auth && (
            <>
              <div className="text-neutral-700">账号：{auth.email}</div>
              {license?.kind === 'active' && (
                <div className="text-neutral-700">
                  会员：{license.tier}{license.expiresAt ? ` · 还有 ${license.daysLeft} 天` : ''}
                  {license.stale && '（离线缓存，下次联网会重验）'}
                </div>
              )}
              {license?.kind === 'expired' && (
                <div className="flex flex-col gap-1">
                  <div className="text-red-600">会员已到期</div>
                  <a
                    href={URLS.purchase}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2 py-1 rounded bg-red-600 text-white text-center hover:bg-red-700"
                  >
                    {PRICING_SUMMARY}
                  </a>
                </div>
              )}
              {license?.kind === 'invalid' && (
                <div className="text-red-600">{license.reason}</div>
              )}
              <a
                href={URLS.setup}
                target="_blank"
                rel="noreferrer"
                className="px-2 py-1 rounded bg-blue-600 text-white text-center hover:bg-blue-700"
              >
                📺 配置 AI 客户端调用
              </a>
              <button
                onClick={onLogout}
                className="px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-50"
              >
                退出登录
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** 首次登录引导：第一次登录、还没有任何脚本时，告诉用户下一步该做什么。
 *  用户可以「我知道了」永久关掉。状态存在 chrome.storage.local，不入 wire 协议。 */
/** 顶部一行，显示当前 Profile 名 + 改名按钮。
 *  多店电商把每家店开成一个 Chrome Profile，这一行让他们一眼确认
 *  「现在录/跑的就是我以为的那家店」。 */
function ProfileBar({
  profile,
  knownStores,
  onRename,
}: {
  profile: ProfileWire | null;
  knownStores: string[];
  onRename: (label: string) => Promise<void>;
}) {
  if (!profile) return null;
  // 未起名 + 账号里已有别家店的脚本 → 由 HomeView 的「选择店铺」页接管（更突出、可点进），
  // 这里不再重复出一张卡。
  if (!profile.label && knownStores.length > 0) return null;
  // 未起名、且账号里也没有任何已归属脚本 = 纯首次用户：保持极简，不打扰。
  if (!profile.label) {
    return (
      <div className="flex items-center justify-between text-xs text-neutral-400 -mt-1">
        <span title="只有同平台运营多个店、每店一个 Chrome 时才需要。单店用户无需设置——脚本对你的 AI 全部可见。">
          🏪 多店隔离：未设置（单店无需管）
        </span>
        <button
          onClick={async () => {
            const next = prompt(
              '如果这个 Chrome 用来运营某个店，给它起个店名（比如「店2 小红书」），本店录的脚本会跟别的店隔离。\n单店用户留空即可：',
              ''
            );
            if (next == null) return;
            const trimmed = next.trim();
            if (!trimmed) return;
            await onRename(trimmed);
          }}
          className="text-blue-600 hover:underline"
        >
          设置店名
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between text-xs text-neutral-600 -mt-1">
      <span>
        🏪 当前店铺：<span className="font-medium text-neutral-800">{profile.label}</span>
      </span>
      <div className="flex items-center gap-2">
        <button
          onClick={async () => {
            const next = prompt('改店名：', profile.label);
            if (next == null) return;
            const trimmed = next.trim();
            if (!trimmed || trimmed === profile.label) return;
            await onRename(trimmed);
          }}
          className="text-blue-600 hover:underline"
        >
          改名
        </button>
        <button
          onClick={async () => {
            if (!confirm(`取消店名「${profile.label}」？本店脚本会变回「无归属」，对所有 Chrome 可见。`)) return;
            await onRename('');
          }}
          className="text-neutral-400 hover:underline"
        >
          取消
        </button>
      </div>
    </div>
  );
}

/** 发给用户 AI 的安装提示词（引导第 2 步主路径，2026-08-10 Carl 拍「AI 替用户装」）。
 *  ai-install 页 = 给 AI 读的分步安装说明（webxport-site 并行在建）。URL 用
 *  kaerai.club 直连——webxport.cn 会 301 过去，少一跳是一跳，AI 抓取更稳。 */
const AI_INSTALL_PROMPT =
  '帮我安装 webxport 的 MCP：打开 https://webxport.kaerai.club/ai-install 读安装步骤，' +
  '在这台电脑上执行，装完验证你能列出 webxport 的工具，然后告诉我下一步该做什么。';

/** 4 步引导。每步根据用户实际状态自动推进——不让用户卡在"我下一步该干啥"。
 *   1. 还没录脚本 → 录第一个脚本
 *   2. 录了脚本但 MCP 没连上 → 安装 MCP（复制命令贴 Claude Code）
 *   3. MCP 连上了但还没人调过 → 在 Claude Code 输入测试 prompt
 *   4. AI 调过至少一次 → 完成，礼貌淡出 + 不再显示
 *  用户可以"先跳过"——本地 dismissed 标记 + 半年后再提醒。 */
function OnboardingCard({
  auth,
  scriptCount,
  recording,
  mcpState,
}: {
  auth: boolean;
  scriptCount: number;
  recording: boolean;
  mcpState: McpStateWire | null;
}) {
  const KEY = 'webxport.onboarding.dismissed';
  const AI_COPIED_KEY = 'webxport.onboarding.aiCopiedAt';
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [os, setOs] = useState<'win' | 'unix'>(
    navigator.userAgent.includes('Windows') ? 'win' : 'unix'
  );
  /** 「发给 AI 的安装提示词」复制时间。存 storage：popup 关了再开，等待态不丢。 */
  const [aiCopiedAt, setAiCopiedAt] = useState<number | null>(null);
  const [aiCopyFlash, setAiCopyFlash] = useState(false);

  useEffect(() => {
    chrome.storage.local.get([KEY, AI_COPIED_KEY]).then((out) => {
      setDismissed(!!out[KEY]);
      const t = out[AI_COPIED_KEY];
      if (typeof t === 'number') setAiCopiedAt(t);
    });
  }, []);

  const copyAiPrompt = async () => {
    try {
      await navigator.clipboard.writeText(AI_INSTALL_PROMPT);
      const now = Date.now();
      setAiCopiedAt(now);
      setAiCopyFlash(true);
      setTimeout(() => setAiCopyFlash(false), 3000);
      void chrome.storage.local.set({ [AI_COPIED_KEY]: now });
    } catch (e) {
      console.error('[onboarding] copy ai prompt failed:', e);
    }
  };

  // 录制中不抢戏；未登录也不显示（先让用户搞定登录）
  if (!auth || recording || dismissed !== false) return null;

  // 推断当前步骤
  let step: 1 | 2 | 3 | 4;
  if (scriptCount === 0) step = 1;
  else if (!mcpState?.connected) step = 2;
  else if (!mcpState.firstCallAt) step = 3;
  else step = 4;

  const dismiss = async () => {
    await chrome.storage.local.set({ [KEY]: true });
    setDismissed(true);
  };

  return (
    <div className="rounded border border-blue-200 bg-blue-50 text-xs p-3 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <div className="font-semibold text-blue-900">🚀 装好了——还差 {4 - step + 1} 步让 AI 用起你的工具</div>
        <StepDots step={step} />
      </div>

      {step === 1 && (
        <>
          <div className="text-blue-800 leading-relaxed">
            <span className="font-semibold">第 1 步：录第一个脚本</span>。
            想想你最常打开下载的后台数据（小红书笔记日报、抖店销售榜……），按
            "开始录制" → 走一遍日常操作 → 停止。AI 之后能用一句话调任意日期。
          </div>
          <div className="text-blue-700 text-[11px]">建议 30 秒内能录完。停在"下载按钮被点击"那一步。</div>
          <a
            href={`${URLS.site}/how-to-record`}
            target="_blank"
            rel="noopener noreferrer"
            className="self-start mt-0.5 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700"
          >
            ▶ 没录过？看 60 秒演示
          </a>
        </>
      )}

      {step === 2 && (
        <>
          <div className="text-blue-800 leading-relaxed">
            <span className="font-semibold">第 2 步：把 webxport 接进你的 AI</span>。
            最省事的做法：复制下面这段话发给你的 AI（Claude Code / Cursor / Codex 都行），让它替你装：
          </div>
          <button
            onClick={copyAiPrompt}
            className={`w-full px-3 py-2 rounded text-[12px] font-semibold text-white ${
              aiCopyFlash ? 'bg-emerald-600' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {aiCopyFlash ? '✓ 已复制，去粘贴给你的 AI' : '📋 复制这段话，发给你的 AI'}
          </button>
          {aiCopiedAt !== null && (
            <div className="text-blue-700 text-[11px] leading-relaxed">
              <span className="inline-block animate-pulse">●</span> 正在等 AI 装好并连上……
              （装完要<strong>重启 AI 客户端或新开一个会话</strong>才会生效；连上后这里自动进入下一步）
            </div>
          )}
          {aiCopiedAt !== null && Date.now() - aiCopiedAt > 60_000 && (
            <div className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 text-[11px] leading-relaxed">
              超过 1 分钟还没连上？
              <br />· 确认 AI 已把安装做完（Claude Code 可让它跑 <code>claude mcp list</code> 看有没有 webxport）
              <br />· 装完必须重启 AI 客户端（或新开会话）
              <br />· 还不行看 <a href={URLS.setup} target="_blank" rel="noopener noreferrer" className="underline">安装指南</a>
            </div>
          )}
          <details className="text-[11px] text-blue-700">
            <summary className="cursor-pointer select-none">手动安装（自己贴命令）</summary>
            <div className="mt-1.5 flex flex-col gap-1.5">
              <div className="flex gap-1">
                {(['win', 'unix'] as const).map((o) => (
                  <button
                    key={o}
                    onClick={() => setOs(o)}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      os === o ? 'bg-blue-600 text-white' : 'bg-white border border-blue-200 text-blue-700'
                    }`}
                  >{o === 'win' ? 'Windows' : 'Mac / Linux'}</button>
                ))}
              </div>
              <div>Claude Code：在<strong>终端</strong>（不是 AI 对话框）跑一次：</div>
              <CopyableCommand
                cmd={os === 'win'
                  ? 'claude mcp add -s user webxport -- cmd /c npx -y @webxport/mcp'
                  : 'claude mcp add -s user webxport npx -y @webxport/mcp'}
              />
              <div>
                Cursor / Codex 用户：把 <code>{os === 'win'
                  ? `{"command":"cmd","args":["/c","npx","-y","@webxport/mcp"]}`
                  : `{"command":"npx","args":["-y","@webxport/mcp"]}`}</code> 加到 mcp.json
                的 mcpServers.webxport 里
              </div>
              <div className="text-amber-700">⚠️ 跑完命令要<strong>重启 AI 客户端</strong>（或新开会话）才会生效，连上后这里自动进入下一步。</div>
            </div>
          </details>
        </>
      )}

      {step === 3 && (
        <>
          <div className="text-emerald-700 text-[11px]">
            ✓ MCP 服务器连上了（{mcpState?.connectionCount ?? 1} 个连接）
          </div>
          <div className="text-blue-800 leading-relaxed">
            <span className="font-semibold">第 3 步：让 AI 试调一下</span>。
            在 Claude Code（或 Cursor 等）里粘贴这句：
          </div>
          <CopyableCommand cmd="列出我所有的 webxport 脚本" />
          <div className="text-blue-700 text-[11px]">
            AI 应该返回脚本列表。下一步会自动解锁。
          </div>
          <a
            href={`${URLS.site}/ai-guide`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-700 text-[11px] underline hover:text-blue-900 inline-flex items-center gap-1"
          >
            AI 用得不对？复制一段「使用守则」给它 →
          </a>
        </>
      )}

      {step === 4 && (
        <>
          <div className="text-emerald-700 font-medium">✓ 你的 Chrome 现在是 AI 的工具箱了</div>
          <div className="text-blue-800 leading-relaxed text-[11px]">
            随便跟 AI 说"用 webxport 拉昨天的小红书数据"——它会自己调你录的脚本。
            遇到问题加微信反馈：webxport.cn
          </div>
          <button
            onClick={dismiss}
            className="self-end px-2 py-1 rounded bg-emerald-600 text-white text-[11px] hover:bg-emerald-700"
          >完成引导</button>
        </>
      )}

      {step < 4 && (
        <button
          onClick={dismiss}
          className="self-end text-blue-600 hover:text-blue-800 text-[11px] underline"
        >以后再说</button>
      )}
    </div>
  );
}

function StepDots({ step }: { step: 1 | 2 | 3 | 4 }) {
  return (
    <div className="flex items-center gap-1">
      {[1, 2, 3, 4].map(n => (
        <span
          key={n}
          className={`w-1.5 h-1.5 rounded-full ${n < step ? 'bg-emerald-500' : n === step ? 'bg-blue-500' : 'bg-blue-200'}`}
        />
      ))}
    </div>
  );
}

function CopyableCommand({ cmd }: { cmd: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-stretch gap-1.5">
      <code className="flex-1 bg-white border border-blue-200 rounded px-2 py-1 text-[11px] font-mono break-all">
        {cmd}
      </code>
      <button
        onClick={() => {
          navigator.clipboard.writeText(cmd).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="px-2 rounded bg-blue-600 text-white text-[11px] hover:bg-blue-700 whitespace-nowrap"
      >{copied ? '已复制' : '复制'}</button>
    </div>
  );
}

/** 顶部同步状态横幅。3 种状态：
 *   - 全 synced + 启用：默认隐藏（不打扰）
 *   - 有 dirty + 启用：橙色「N 个脚本未同步，正在重试」
 *   - 禁用（未登录 / 无 license）：红色「同步停止：原因」+ 引导按钮 */
function SyncBanner({ state }: { state: SyncStateWire | null }) {
  if (!state) return null;
  const pending = state.dirtyScriptIds.length + state.pendingDeleteIds.length;

  // Disabled — most urgent case to surface
  if (!state.enabled) {
    if (pending === 0) return null; // no data to lose, no banner needed
    const reason = state.disabledReason === 'no_auth'
      ? '未登录 — 这些脚本只在本地，换设备会丢'
      : '会员已到期 — 这些脚本只在本地，AI 也调不了';
    return (
      <div className="rounded border border-red-300 bg-red-50 text-xs px-2 py-2 flex flex-col gap-1">
        <div className="font-semibold text-red-800">⚠ 同步停止</div>
        <div className="text-red-700">
          {pending} 个脚本{state.pendingDeleteIds.length > 0 ? ` + ${state.pendingDeleteIds.length} 个删除` : ''}还没上云。{reason}。
        </div>
        <div className="text-red-700 text-[11px]">
          建议立即「📤 导出全部」备份，或解决登录/会员问题。
        </div>
      </div>
    );
  }

  // Enabled + everything synced — quiet success state (small footnote)
  if (pending === 0) {
    if (!state.lastSuccessAt) return null;
    return (
      <div className="text-[11px] text-emerald-600 px-1">
        ☁ 已同步
      </div>
    );
  }

  // Enabled + still pending — temporary state, retrying
  return (
    <div className="rounded border border-amber-300 bg-amber-50 text-xs px-2 py-2 flex flex-col gap-1">
      <div className="font-semibold text-amber-800">⏳ {pending} 个脚本正在上传</div>
      {state.lastFailure && (
        <div className="text-amber-700 text-[11px] truncate">
          上次失败：{state.lastFailure.message}
        </div>
      )}
    </div>
  );
}

function UpdateBanner({ state }: { state: UpdateStateWire | null }) {
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'done' | 'error'>('idle');
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    return () => { mounted.current = false; };
  }, []);

  if (!state || !state.hasUpdate || !state.downloadUrl) return null;
  const { downloadUrl: url, latest, current, notes } = state;

  async function handleDownload() {
    setPhase('downloading');
    setError('');
    try {
      // Defense-in-depth：update-check 已挡一次，popup 再挡一次。
      // 任何一层先被绕过都拦得住。
      if (!ALLOWED_DOWNLOAD_URL.test(url)) {
        throw new Error('下载链接不合法，请到 webxport.cn 手动下载');
      }
      const filename = url.split('/').pop() || `webxport-${latest}.zip`;
      const id = await new Promise<number>((resolve, reject) => {
        chrome.downloads.download({ url, filename, saveAs: false }, (dlId) => {
          const err = chrome.runtime.lastError;
          if (err || dlId === undefined) {
            reject(new Error(err?.message || '下载失败'));
          } else {
            resolve(dlId);
          }
        });
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          chrome.downloads.onChanged.removeListener(listener);
          reject(new Error('下载超时'));
        }, 30_000);
        const listener = (delta: chrome.downloads.DownloadDelta) => {
          if (delta.id !== id) return;
          const next = delta.state?.current;
          if (next === 'complete') {
            clearTimeout(timer);
            chrome.downloads.onChanged.removeListener(listener);
            resolve();
          } else if (next === 'interrupted') {
            clearTimeout(timer);
            chrome.downloads.onChanged.removeListener(listener);
            reject(new Error('下载中断'));
          }
        };
        chrome.downloads.onChanged.addListener(listener);
      });
      chrome.downloads.show(id);
      if (!mounted.current) return;
      setPhase('done');
    } catch (e) {
      if (!mounted.current) return;
      setError((e as Error).message);
      setPhase('error');
    }
  }

  return (
    <div className="rounded border border-blue-200 bg-blue-50 text-blue-800 text-xs px-2 py-2 flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="font-semibold">新版本可用</span>
        <span className="font-mono text-blue-600">{current} → {latest}</span>
        {phase === 'idle' && (
          <button
            onClick={handleDownload}
            className="ml-auto px-2 py-0.5 rounded bg-blue-600 text-white hover:bg-blue-700"
          >
            一键下载
          </button>
        )}
        {phase === 'downloading' && (
          <span className="ml-auto text-blue-600">下载中…</span>
        )}
        {phase === 'done' && (
          <span className="ml-auto text-green-700 font-semibold">✓ 已下载</span>
        )}
        {phase === 'error' && (
          <button
            onClick={handleDownload}
            className="ml-auto px-2 py-0.5 rounded bg-red-600 text-white hover:bg-red-700"
          >
            重试
          </button>
        )}
      </div>
      {phase === 'error' && (
        <div className="text-red-700 mt-1">{error}</div>
      )}
      {phase === 'done' && (
        <ol className="list-decimal list-inside text-blue-800 mt-1 pl-1 leading-snug space-y-0.5">
          <li>已为你打开下载文件夹，双击 zip 解压</li>
          <li>把解压出来的文件 <b>覆盖</b> 到原 webXport 扩展文件夹（同名替换）</li>
          <li>打开 <span className="font-mono">chrome://extensions/</span>，找到 webXport 点 ⟳ 刷新</li>
        </ol>
      )}
      {phase === 'idle' && notes.length > 0 && (
        <ul className="list-disc list-inside text-blue-700 mt-1 pl-1 leading-tight">
          {notes.slice(0, 3).map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function summary(auth: AuthWire | null, license: LicenseStatusWire | null): string {
  if (!auth) return '未登录 · 点开登录';
  if (!license) return `${auth.email} · 加载中…`;
  switch (license.kind) {
    case 'active': return `${auth.email} · ${license.expiresAt ? `${license.daysLeft} 天` : '已激活'}`;
    case 'expired': return `${auth.email} · 会员已到期`;
    case 'invalid': return `${auth.email} · ${license.reason}`;
    case 'unactivated': return auth.email;
  }
}

function SettingsBar({
  settings,
  onChange,
}: {
  settings: SettingsWire | null;
  onChange: (next: SettingsWire) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  // 下载位置输入框本地暂存，失焦才保存——每敲一个字就写 storage 太吵。
  const [rootDraft, setRootDraft] = useState<string | null>(null);
  if (!settings) return null;

  return (
    <div className="border rounded text-xs bg-neutral-50 text-neutral-600 border-neutral-200">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-2 py-1 flex items-center gap-2"
      >
        <span className="flex-1 text-left">设置</span>
        <span className="opacity-60">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && (
        <div className="px-2 pb-2 flex flex-col gap-2 border-t border-current/20 pt-2">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.reportPlatforms}
              onChange={(e) => onChange({ ...settings, reportPlatforms: e.target.checked })}
              className="mt-0.5"
            />
            <span className="flex-1">
              <span className="font-medium text-neutral-800">上报已跑通的网站域名</span>
              <span className="block text-neutral-500 mt-0.5">
                仅上传域名（如 ark.xiaohongshu.com），不传 URL / 数据 / 身份信息。
                用于 webxport.cn 的「社区跑通」公开列表。
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.reportFailures}
              onChange={(e) => onChange({ ...settings, reportFailures: e.target.checked })}
              className="mt-0.5"
            />
            <span className="flex-1">
              <span className="font-medium text-neutral-800">脚本失败时上报诊断信息</span>
              <span className="block text-neutral-500 mt-0.5">
                帮我们快速适配新平台。失败时会上传这次导出实际发出的请求与服务器响应（
                <strong>可能含店铺 ID、日期范围等业务数据</strong>）+ 最近 80 行日志；
                <strong>不传登录密码 / cookie</strong>。关掉后不再向服务器发送任何诊断与使用数据。
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.apiReplayEnabled}
              onChange={(e) => onChange({ ...settings, apiReplayEnabled: e.target.checked })}
              className="mt-0.5"
            />
            <span className="flex-1">
              <span className="font-medium text-neutral-800">允许 API 加速重放（总闸）</span>
              <span className="block text-neutral-500 mt-0.5">
                默认开。开启时只在<strong>已验证的平台</strong>（小红书/天猫/抖音/京东/BigSeller）用 API 直连（秒级 + AI 可调任意日期）；新平台仍走稳定的点击重放。
                单条脚本的导出方式可在脚本详情「高级：导出方式」里单独指定。
                <br/>
                关掉 = <strong>所有脚本一律走点击重放</strong>，慢一点（10-30 秒）但不受平台反爬升级影响。
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <span className="flex-1">
              <span className="font-medium text-neutral-800">下载位置（下载文件夹内的子目录）</span>
              <input
                type="text"
                value={rootDraft ?? settings.downloadRoot}
                placeholder="webxport（默认）"
                onChange={(e) => setRootDraft(e.target.value)}
                onBlur={() => {
                  if (rootDraft !== null && rootDraft !== settings.downloadRoot) {
                    void onChange({ ...settings, downloadRoot: rootDraft });
                  }
                  setRootDraft(null);
                }}
                className="mt-1 w-full border border-neutral-300 rounded px-1.5 py-1 text-xs bg-white"
              />
              <span className="block text-neutral-500 mt-0.5">
                导出文件会存到 Chrome 下载文件夹里的这个子目录下（可多级，如 数据/店1；
                每条脚本再各占一个子文件夹）。留空 = 默认 webxport，行为不变。
                <br />
                ⚠️ Chrome 只允许扩展把文件存在浏览器「下载内容位置」<strong>里面</strong>，
                这里做不了任意盘符/绝对路径。想换根位置：Chrome 设置 → 下载内容 → 位置。
                改动只影响之后的下载，已存文件不会搬家。
              </span>
            </span>
          </label>
          <ReplayGuideButton />
        </div>
      )}
    </div>
  );
}

function ErrorBar({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div className="flex items-start gap-2 rounded bg-red-50 border border-red-200 p-2 text-xs text-red-700">
      <span className="flex-1">{message}</span>
      <button onClick={onClose} className="text-red-500 hover:text-red-700">×</button>
    </div>
  );
}

function RecordingBar({
  rec,
  onStop,
  onCancel,
}: {
  rec: RecordingState;
  onStop: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="rounded bg-amber-50 border border-amber-300 p-2 flex flex-col gap-1.5 text-sm">
      <div className="flex items-center gap-2">
        <span className="inline-block w-2 h-2 rounded-full bg-red-500 animate-pulse" />
        <span className="flex-1">
          正在录制：<b>{rec.name}</b>（{rec.stepCount ?? 0} 步）
        </span>
        <button
          onClick={onStop}
          className="px-2 py-1 rounded bg-emerald-600 text-white text-xs hover:bg-emerald-700"
        >
          完成
        </button>
        <button
          onClick={onCancel}
          className="px-2 py-1 rounded bg-neutral-200 text-neutral-700 text-xs hover:bg-neutral-300"
        >
          取消
        </button>
      </div>
      {(rec.stepCount ?? 0) <= 1 && (
        <div className="text-xxs text-amber-800 bg-amber-100 rounded px-2 py-1 leading-relaxed">
          💡 选日期看你要什么：<br />
          · <strong>每天自动拉昨天</strong> → 点页面上的「昨天 / 近7天」按钮（最稳）<br />
          · <strong>要让 AI 任意指定历史日期</strong> → 用<strong>日历手选</strong>日期范围<br />
          两者都<strong>别只点一个日历格子</strong>——那样日期会被永久锁死。
        </div>
      )}
    </div>
  );
}

function HomeView({
  scripts,
  dirtyIds,
  profile,
  onStartRecording,
  onOpen,
  onSwitchStore,
  onImportScripts,
}: {
  scripts: Script[];
  dirtyIds: Set<string>;
  profile: ProfileWire | null;
  onStartRecording: (name: string, store: string) => void;
  onOpen: (id: string) => void;
  onSwitchStore: (label: string) => void;
  onImportScripts: (incoming: Script[]) => Promise<void>;
}) {
  const [name, setName] = useState('');
  // 店铺名 = 这个 Chrome 归属的店。预填当前店名（起过的人直接确认即可），
  // 第一次录的人填一次，以后自动带出。换设备重装会被云端自动恢复（见 background）。
  const [store, setStore] = useState(profile?.label ?? '');
  useEffect(() => { setStore(profile?.label ?? ''); }, [profile?.label]);
  // 店铺名是这台 Chrome 的固定属性、设一次就够——起过名的默认折叠成一行小字，
  // 不每次录都摆个大输入框；想改点「改」再展开。
  const [editStore, setEditStore] = useState(false);
  // 在「选择店铺」页点「新建店铺」→ 切到录制表单（空店名）。
  const [creatingNew, setCreatingNew] = useState(false);

  const myId = profile?.id ?? '';
  const named = !!profile?.id;

  // 所有已归属脚本按店分组——给「选择店铺」页用。
  const storesByLabel = new Map<string, Script[]>();
  for (const s of scripts) {
    if (s.ownerProfileLabel) {
      const arr = storesByLabel.get(s.ownerProfileLabel) ?? [];
      arr.push(s);
      storesByLabel.set(s.ownerProfileLabel, arr);
    }
  }
  const allStores = [...storesByLabel.entries()].sort((a, b) => b[1].length - a[1].length);

  // ── 模式一：还没进入任何店 + 已有店 → 「选择店铺」 ──
  // 更新/重装后 Profile 名丢了，不逼用户重建店——直接点已有的店进去（re-claim）。
  // 以店铺为维度：先选店，再进去管脚本。
  if (!named && allStores.length > 0 && !creatingNew) {
    return (
      <div className="flex flex-col gap-2">
        <div className="text-sm font-medium text-neutral-800">选择你的店铺</div>
        <div className="text-[11px] text-neutral-400 -mt-1 leading-relaxed">
          点进哪家店，就管哪家店的脚本。这台 Chrome 登录的是哪家店，就点哪家。
        </div>
        {allStores.map(([label, list]) => (
          <button
            key={label}
            onClick={() => onSwitchStore(label)}
            className="flex items-center justify-between border rounded-lg px-3 py-2.5 bg-white hover:bg-blue-50 hover:border-blue-300 text-left transition-colors"
          >
            <span className="flex items-center gap-2 min-w-0">
              <span>🏪</span>
              <span className="font-medium text-neutral-800 truncate">{label}</span>
            </span>
            <span className="text-xs text-neutral-400 shrink-0">{list.length} 个脚本 →</span>
          </button>
        ))}
        <button
          onClick={() => { setStore(''); setCreatingNew(true); }}
          className="border border-dashed border-neutral-300 rounded-lg px-3 py-2 text-sm text-blue-600 hover:bg-blue-50"
        >
          ＋ 新建店铺
        </button>
        <ImportExportRow scripts={scripts} onImportScripts={onImportScripts} />
      </div>
    );
  }

  // ── 模式二：已进入某店（或首次用 / 正在新建）→ 录制表单 + 当前店脚本 ──
  const mine = scripts.filter((s) => !s.ownerProfileId || s.ownerProfileId === myId);
  const othersByStore = new Map<string, Script[]>();
  for (const s of scripts) {
    if (s.ownerProfileId && s.ownerProfileId !== myId) {
      const k = s.ownerProfileLabel ?? s.ownerProfileId;
      const arr = othersByStore.get(k) ?? [];
      arr.push(s);
      othersByStore.set(k, arr);
    }
  }

  return (
    <>
      {/* 正在新建店铺时，给个返回选择页的入口（不改任何归属，纯本地切视图） */}
      {creatingNew && allStores.length > 0 && (
        <button
          onClick={() => setCreatingNew(false)}
          className="text-[11px] text-blue-600 hover:underline self-start"
        >
          ← 返回选择店铺
        </button>
      )}
      <div className="flex flex-col gap-1.5 border rounded-lg p-2.5 bg-neutral-50">
        <div className="text-xs font-medium text-neutral-700">＋ 录制新脚本</div>
        {(!named || editStore) ? (
          <input
            value={store}
            onChange={(e) => setStore(e.target.value)}
            placeholder="店铺名（随便起，如「我的店」）"
            className="border rounded px-2 py-1 text-sm bg-white"
            autoFocus={editStore}
          />
        ) : (
          <div className="text-[11px] text-neutral-500 flex items-center gap-1.5">
            录到店铺 <span className="font-medium text-neutral-700">{store}</span>
            <button onClick={() => setEditStore(true)} className="text-blue-600 hover:underline">改</button>
          </div>
        )}
        <div className="flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="脚本名（如：千帆笔记）"
            className="flex-1 border rounded px-2 py-1 text-sm bg-white"
          />
          <button
            disabled={!name.trim() || !store.trim()}
            onClick={() => {
              onStartRecording(name.trim(), store.trim());
              setName('');
            }}
            className="px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:bg-neutral-300 whitespace-nowrap"
          >
            开始录制
          </button>
        </div>
        <RecipeHint />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs text-neutral-500 shrink-0">
            已保存脚本（{mine.length}）
          </div>
          <CopyAiPromptButton scripts={mine} />
        </div>
        {mine.length === 0 && scripts.length === 0 && (
          <div className="text-sm text-neutral-400 py-4 text-center">还没有脚本，先去录一个</div>
        )}
        {mine.length === 0 && othersByStore.size > 0 && (
          <div className="text-sm text-neutral-400 py-3 text-center">
            当前店铺{profile?.label ? `「${profile.label}」` : ''}下还没脚本；别家店的在下面折叠着
          </div>
        )}
        {mine.map((s) => (
          <ScriptRow
            key={s.id}
            script={s}
            dirty={dirtyIds.has(s.id)}
            currentProfileId={profile?.id ?? null}
            onOpen={() => onOpen(s.id)}
          />
        ))}

        {[...othersByStore.entries()].map(([storeName, list]) => (
          <details key={storeName} className="mt-1 rounded border border-neutral-200 bg-neutral-50">
            <summary className="cursor-pointer select-none text-xs text-neutral-500 px-2 py-1.5">
              🏪 {storeName} —— 别的店，{list.length} 个脚本（已折叠）
            </summary>
            <div className="flex flex-col gap-1 p-1">
              {list.map((s) => (
                <ScriptRow
                  key={s.id}
                  script={s}
                  dirty={dirtyIds.has(s.id)}
                  currentProfileId={profile?.id ?? null}
                  onOpen={() => onOpen(s.id)}
                />
              ))}
            </div>
          </details>
        ))}
      </div>

      <ImportExportRow scripts={scripts} onImportScripts={onImportScripts} />
    </>
  );
}


/** 「再看一次录制引导」。
 *
 *  要解决的：`FIRST_RECORD_DONE_KEY` 这个标记全代码只有写、没有任何地方清除。第一次录制时
 *  没看懂就把卡收了，那张引导卡再也不会出现 —— 只能看一次。
 *
 *  🔴 只清这一个标记。popup 那张四步引导卡用的是 `webxport.onboarding.dismissed`，那是另一套
 *  东西、有它自己的「以后再说」逻辑，不归这个按钮管。所以措辞也不写「重置新手引导」，
 *  免得人以为两个一起重置了。
 */
function ReplayGuideButton() {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-start gap-2">
      <button
        onClick={async () => {
          await chrome.storage.local.remove(FIRST_RECORD_DONE_KEY);
          setDone(true);
        }}
        className="px-2 py-1 border border-neutral-300 rounded bg-white text-neutral-700 shrink-0"
      >
        再看一次录制引导
      </button>
      <span className="flex-1 text-neutral-500 mt-0.5">
        {done ? '好了，下次开录时页面上那张卡会重新展开。' : '页面上那张「录制开始了」的卡，下次开录时重新展开一遍。'}
      </span>
    </div>
  );
}

/** 站在电商后台页面上、正要点「开始录制」的那一刻，告诉他别人在这个页面上是怎么导的。
 *
 *  三层退（`matchRecipe`）：这个页面有配方 → 显示这一条；没有但同域名有通用手势 → 显示手势；
 *  再没有 → 返回 null，popup 保持原样。**不做「暂无数据」空状态** —— 大多数页面都匹配不上，
 *  每次都占一块地方说「没有」，比什么都不说更烦人。
 *
 *  摆在「开始录制」按钮下面，不摆上面 —— 按钮的位置不能被它顶下去。 */
function RecipeHint() {
  const [hit, setHit] = useState<RecipeHit | null>(null);

  useEffect(() => {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => setHit(matchRecipe(tabs[0]?.url)))
      .catch(() => setHit(null));
  }, []);

  if (!hit) return null;

  if (hit.kind === 'platform') {
    const g = hit.gesture;
    return (
      <div className="mt-0.5 pt-2 border-t border-neutral-200 flex flex-col gap-1.5">
        <div className="text-[11px] text-neutral-500 leading-relaxed">
          你开着的是<span className="font-medium text-neutral-700">{g.platform}</span>，{g.headline}
        </div>
        <RecipeSteps steps={g.steps} />
        {g.note && <div className="text-[10px] text-neutral-400 leading-relaxed">{g.note}</div>}
        <div className="text-[10px] text-neutral-400">{RECIPES_COLLECTED_NOTE}</div>
      </div>
    );
  }

  const r = hit.recipe;
  const [main, ...rest] = r.variants;
  const hasMore = rest.length > 0 || (r.optional?.length ?? 0) > 0;

  return (
    <div className="mt-0.5 pt-2 border-t border-neutral-200 flex flex-col gap-1.5">
      <div className="text-[11px] text-neutral-500 leading-relaxed">
        你开着的是{r.platform}的
        <span className="font-medium text-neutral-700">{r.page}</span>，{supportText(r)}
      </div>
      <RecipeSteps steps={main.steps} />
      <div className="text-[10px] text-neutral-400">{timingText(r)}</div>
      {r.tip && <div className="text-[10px] text-neutral-400 leading-relaxed">{r.tip}</div>}
      {hasMore && (
        <details className="text-[10px] text-neutral-400">
          <summary className="cursor-pointer select-none">还有别的走法</summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {rest.map((v, i) => (
              <div key={i} className="flex flex-col gap-1">
                {v.label && <div>{v.label}</div>}
                <RecipeSteps steps={v.steps} />
              </div>
            ))}
            {r.optional?.map((o, i) => (
              <div key={`o${i}`} className="flex flex-col gap-1">
                <div>{o.label}（点下载之前加这几步）</div>
                <RecipeSteps steps={o.steps} />
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="text-[10px] text-neutral-400">{RECIPES_COLLECTED_NOTE}</div>
    </div>
  );
}

/** 步骤序列。平台按钮文字原样摆出来，380px 宽度里放不下就换行。 */
function RecipeSteps({ steps }: { steps: string[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
      {steps.map((s, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-neutral-300 text-[10px]">→</span>}
          <span className="px-1.5 py-0.5 rounded bg-white border border-neutral-200 text-[11px] text-neutral-700 break-all">
            {s}
          </span>
        </span>
      ))}
    </div>
  );
}

function ImportExportRow({
  scripts,
  onImportScripts,
}: {
  scripts: Script[];
  onImportScripts: (incoming: Script[]) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  return (
    <div className="border-t border-neutral-200 pt-2 flex items-center gap-2 text-xs">
      <button
        disabled={scripts.length === 0}
        onClick={() => downloadAllScripts(scripts)}
        className="px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-50 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        📤 导出全部
      </button>
      <label className="px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-50 cursor-pointer">
        📥 导入
        <input
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = ''; // reset so the same file can be re-picked
            if (!file) return;
            setBusy(true);
            setFeedback(null);
            try {
              // Gate on file.size BEFORE reading — otherwise a giant JSON
              // freezes the popup during file.text() / JSON.parse.
              if (file.size > MAX_IMPORT_BYTES) {
                throw new Error(`文件 ${(file.size / 1024 / 1024).toFixed(1)}MB 超过上限 ${MAX_IMPORT_BYTES / 1024 / 1024}MB`);
              }
              const text = await file.text();
              const parsed = JSON.parse(text);
              const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
              const valid: Script[] = [];
              for (const candidate of list) {
                const normalized = normalizeImported(candidate);
                if (normalized) valid.push(normalized);
              }
              if (valid.length === 0) throw new Error('文件里没有可识别的脚本');
              await onImportScripts(valid);
              const skipped = list.length - valid.length;
              setFeedback(`✓ 导入了 ${valid.length} 个脚本${skipped > 0 ? `（跳过 ${skipped} 个格式不对的）` : ''}`);
            } catch (err) {
              setFeedback(`✗ ${(err as Error).message}`);
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {busy && <span className="text-neutral-500">处理中…</span>}
      {feedback && <span className="text-neutral-600 truncate flex-1">{feedback}</span>}
    </div>
  );
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB — generous for hundreds of scripts

/** Validate AND normalize an imported script. Missing optional fields get
 *  reasonable defaults so the script doesn't crash replay later. Returns
 *  null if the object isn't recognizable as a script (missing core fields). */
function normalizeImported(o: unknown): Script | null {
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.targetUrl !== 'string' || !Array.isArray(r.steps)) {
    return null;
  }
  const schedule =
    r.schedule && typeof r.schedule === 'object' && typeof (r.schedule as Record<string, unknown>).timeOfDay === 'string'
      ? (r.schedule as { timeOfDay: string })
      : { timeOfDay: '' };
  const archive =
    r.archive && typeof r.archive === 'object' && typeof (r.archive as Record<string, unknown>).folderName === 'string'
      ? (r.archive as { folderName: string })
      : { folderName: r.name };
  const runs = Array.isArray(r.runs) ? (r.runs as RunResult[]) : [];
  return {
    id: r.id,
    name: r.name,
    targetUrl: r.targetUrl,
    steps: r.steps as Script['steps'],
    schedule,
    archive,
    runs,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : Date.now(),
    updatedAt: Date.now(), // re-stamp so cloud sync's LWW takes our copy
    apiChains: Array.isArray(r.apiChains) ? (r.apiChains as ApiChain[]) : undefined,
    apiParams: Array.isArray(r.apiParams) ? (r.apiParams as ApiParam[]) : undefined,
  };
}

function downloadAllScripts(scripts: Script[]): void {
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `webxport-scripts-${stamp}.json`;
  triggerJsonDownload(filename, scripts);
}

function downloadSingleScript(script: Script): void {
  const safe = script.name.replace(/[^\w一-鿿-]+/g, '_').slice(0, 30) || 'script';
  triggerJsonDownload(`webxport-${safe}.json`, script);
}

function triggerJsonDownload(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    // If a.click() throws (rare, but possible), still clean up.
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function ScriptRow({
  script,
  dirty,
  currentProfileId,
  onOpen,
}: {
  script: Script;
  dirty: boolean;
  currentProfileId: string | null;
  onOpen: () => void;
}) {
  const isForeign =
    !!script.ownerProfileId &&
    !!currentProfileId &&
    script.ownerProfileId !== currentProfileId;
  const health = computeHealth(script);
  return (
    <button
      onClick={onOpen}
      className={`text-left border rounded p-2 hover:bg-neutral-100 flex flex-col gap-1 ${isForeign ? 'bg-neutral-50 border-dashed' : ''} ${health.level === 'red' ? 'border-red-300' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <HealthDot health={health} />
        <span className={`text-sm font-medium truncate flex-1 ${isForeign ? 'text-neutral-500' : ''}`}>{script.name}</span>
        <SyncDot dirty={dirty} />
        <ScheduleBadge time={script.schedule.timeOfDay} />
      </div>
      <div className="text-xs text-neutral-500 truncate flex items-center gap-1">
        {script.ownerProfileLabel && (
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] ${isForeign ? 'bg-amber-50 text-amber-700 border border-amber-200' : 'bg-blue-50 text-blue-700 border border-blue-100'}`}
            title={isForeign ? '这条脚本在别的 Chrome Profile 录的，当前 Profile 跑大概率会失败' : '这条脚本在当前 Profile 录的'}
          >
            {script.ownerProfileLabel}
          </span>
        )}
        <span className="truncate">
          {script.steps.length} 步 · {hostnameOf(script.targetUrl)}
        </span>
        <DateModeBadge script={script} />
      </div>
      {script.runs[0] && <LastRunBadge run={script.runs[0]} />}
      {health.level === 'red' && health.lastFailureKind && (
        <div className="text-xs text-red-700 bg-red-50 rounded px-1.5 py-0.5">
          ⚠️ {suggestFix(health.lastFailureKind)}
        </div>
      )}
    </button>
  );
}

function McpVersionMismatchBanner({ mcpState }: { mcpState: McpStateWire | null }) {
  if (!mcpState?.connected || !mcpState.serverVersions?.length) return null;
  const extVer = chrome.runtime.getManifest().version;
  // 取 major.minor 对比就够——patch 差异（0.3.0 vs 0.3.1）不算 breaking
  const majorMinor = (v: string) => v.split('.').slice(0, 2).join('.');
  const extMM = majorMinor(extVer);
  const mismatched = mcpState.serverVersions.filter(v => majorMinor(v) !== extMM);
  if (mismatched.length === 0) return null;
  return (
    <div className="border border-amber-300 bg-amber-50 rounded-md p-2 text-xs leading-relaxed">
      <div className="font-medium text-amber-900 mb-1">⚠️ MCP server 版本可能跟扩展不匹配</div>
      <div className="text-amber-800">
        扩展 v{extVer}，MCP server v{mismatched.join(' / ')}。
        某些新功能（dateMode / 单天联动等）可能不生效。
        在终端跑：
      </div>
      <code className="block mt-1 px-2 py-1 bg-amber-100 rounded text-amber-900 font-mono text-[11px]">
        npm update -g @webxport/mcp
      </code>
      <div className="text-amber-700 text-[10px] mt-1">
        然后重启你的 AI 客户端（Claude Code / Cursor 等）。
      </div>
    </div>
  );
}

function DateModeBadge({ script }: { script: Script }) {
  // 读表脚本读的是当前页面呈现的数据、不是按日期导出 → 不套日期标签,单独身份。
  if (isReadTableScript(script)) {
    return (
      <span
        title="读的是当前页面呈现的数据，交给 AI 解析（不是按日期导出文件）"
        className="px-1.5 py-0.5 rounded text-[10px] border whitespace-nowrap bg-sky-50 text-sky-700 border-sky-200 flex-shrink-0"
      >
        📄 读取页面数据
      </span>
    );
  }
  const mode = computeDateMode(script);
  const { text, tooltip, color } = dateModeLabel(mode);
  const cls =
    color === 'green' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
    color === 'amber' ? 'bg-amber-50 text-amber-700 border-amber-200' :
    'bg-neutral-50 text-neutral-500 border-neutral-200';
  return (
    <span
      title={tooltip}
      className={`px-1.5 py-0.5 rounded text-[10px] border whitespace-nowrap ${cls} flex-shrink-0`}
    >
      📅 {text}
    </span>
  );
}

function HealthDot({ health }: { health: ScriptHealth }) {
  const color =
    health.level === 'green' ? 'bg-emerald-500' :
    health.level === 'yellow' ? 'bg-amber-400' :
    health.level === 'red' ? 'bg-red-500' :
    'bg-neutral-300';
  return (
    <span
      title={health.summary}
      className={`inline-block w-2 h-2 rounded-full ${color} flex-shrink-0`}
      aria-label={`健康度 ${health.level}`}
    />
  );
}

function ScheduleBadge({ time }: { time: string }) {
  if (!time) return <span className="text-xs text-neutral-400">未定时</span>;
  return <span className="text-xs text-blue-600">每天 {time}</span>;
}

/** ⏳ 表示这条本地版本和云端有差异，正在等待推送；不显示任何东西 = 已同步。
 *  鼠标悬停 title 给出更详细解释。 */
function SyncDot({ dirty }: { dirty: boolean }) {
  if (!dirty) {
    return (
      <span title="已同步到云端" className="text-xs text-emerald-500" aria-label="已同步">☁</span>
    );
  }
  return (
    <span title="本地有改动，还没上云" className="text-xs text-amber-600" aria-label="待同步">⏳</span>
  );
}

function LastRunBadge({ run }: { run: RunResult }) {
  const color = run.status === 'success' ? 'text-emerald-600' : run.status === 'aborted' ? 'text-amber-600' : 'text-red-600';
  return (
    <div className={`text-xs ${color}`}>
      上次：{describeRun(run)}
    </div>
  );
}

function describeRun(run: RunResult): string {
  // 读表脚本:说"读取",别说"导出/下载"(它产的是给 AI 的文本、不是导出文件)。
  if (isReadTableRun(run)) {
    if (run.status === 'success') return '读到数据 · 已交 AI 解析';
    if (run.status === 'aborted') return '已中止';
    return '没读到数据 · 重新标记表格再试';
  }
  if (run.status === 'success') return `成功，${run.downloadedFiles.length} 个文件${runModeSuffix(run.mode)}`;
  if (run.status === 'aborted') return '已中止';
  return `失败 — ${humanizeError(run.error)}`;
}

/** 这次跑走的哪条路——让用户/作者一眼看出 API 还是点击重放。老 run 没记 mode 就不显示。 */
function runModeSuffix(mode: RunResult['mode']): string {
  if (mode === 'api') return ' · API';
  if (mode === 'click' || mode === 'click_fallback') return ' · 点击';
  return '';
}

/** 把内部技术错误翻译成不懂代码的人能看懂的一句话。原始错误仍保留在诊断上报里，
 *  这里只改给用户看的展示——匹配不到就给个温和兜底，绝不把 `poll exhausted code 5810`
 *  这种鬼话直接糊用户脸上。 */
function humanizeError(raw: string | undefined): string {
  const e = raw ?? '';
  // ⚠️ 必须排在最前面：付费墙拦下的定时任务（license.ts 的 checkScheduledRun）写进
  // 运行历史的那串本来就是人话，原样透出去。不拦的话，「登录已失效」会被下面第一条
  // 翻成「去平台后台重新登录」（说的却是 webXport 自己的登录），试用到期那条更是直接
  // 掉进兜底的「作者已收到诊断」——用户永远不知道定时任务为什么停了。
  // 这个短语在 license.ts 三条文案里都有，test/schedule-paywall.test.ts 锁住不许漂。
  if (/定时任务这次没跑/.test(e)) return e;
  if (/5810|You must login|请先登录|-240309|登录信息已失效|登录已失效|must login/i.test(e))
    return '登录已过期 —— 去这个平台后台重新登录一次再跑就好（不是脚本坏了）';
  if (/未能按请求的日期导出|无法应用你指定的日期参数|不支持日期参数/.test(e))
    return e.split('原始错误：')[0].trim();
  if (e.includes('未下载到文件'))
    return e.slice(e.indexOf('未下载到文件'));
  // ⚠️ 必须排在下面「Chrome 中止下载」那条**前面**：真实报错串是
  // 「下载校验失败：Chrome 中止下载：SERVER_FORBIDDEN」，含「Chrome 中止下载」，
  // 会先被那条截走，翻成「过会儿重试」——而重试一万次都不会好（地址已作废）。
  // 同理它也永远走不到再下面那条 403 分支。登录判定仍优先（放在本条之上）。
  if (isFrozenUrlErrorText(e))
    return '下载链接已失效 —— 存的是录制当天的临时链接，重试没用。重录一次，从点「生成报表」那一步开始录';
  // 下载校验拦下的「空文件 / 拿到的不是数据文件」（downloads.ts checkItem）。放在网络类
  // 分支之前：这两种情况重试没用，用户该做的是手动导一次、确认到底是平台没数据还是脚本失效。
  if (/文件是空的|不是期望的 \.|平台返回的多半是一段错误信息/.test(e))
    return '平台这次没给出数据文件 —— 先自己在平台后台手动导出同一天试试：手动也拿不到就是平台这天没数据，手动能拿到就重录一次脚本';
  if (/Could not establish connection|Receiving end does not exist|无法连接到目标|连不上目标|找不到 URL 匹配的 frame|showing error page/i.test(e))
    return '页面没连上 —— 刷新一下这个平台的页面再跑（常见于扩展刚更新后）';
  if (/超时未找到元素|找不到元素/.test(e))
    return '页面上没找到要点的按钮 —— 多半是平台页面改版了，麻烦在这个平台上重新录一遍';
  if (/日期不符|录制不完整|拉到旧数据/.test(e))
    return '这次拿到的是旧数据 —— 这个平台的导出可能不支持按任意历史日期，建议改用「每天昨天」方式录制';
  if (/下载等待超时|下载超时|NETWORK_FAILED|Chrome 中止下载/i.test(e))
    return '下载没完成 —— 平台生成文件太慢或网络中断，过会儿重试';
  if (/\b403\b|SERVER_FORBIDDEN|不安全的请求/i.test(e))
    return '被平台拦了（多半是登录态或权限）—— 重新登录后再跑';
  if (/新平台候选/.test(e))
    return '这个平台还没适配 —— 作者已收到，会评估支持';
  return '导出没成功 —— 作者已自动收到诊断，会跟进';
}

/** Detailed failure card shown in the script detail view's history. Unlike
 *  the truncated LastRunBadge on the home list, this lets the user read the
 *  whole error message and tells them whether the diagnostic was auto-sent. */
function FailureDetail({ run, reportingOn }: { run: RunResult; reportingOn: boolean }) {
  if (run.status !== 'failed' || !run.error) return null;
  // 读表脚本抓空:八成是标错了区域,让用户自己重标最快,别引导"等作者修"。
  if (isReadTableRun(run)) {
    return (
      <div className="mt-1 p-2 rounded bg-amber-50 border border-amber-200 text-xs">
        <div className="text-amber-900 leading-snug font-medium">
          没读到数据。多半是标错了地方（标的不是表格），或者表格还没加载出来。
        </div>
        <div className="mt-1 text-amber-800">
          重新录一遍、点「标记表格」把要读的表格标准一点，再跑一次。
        </div>
        <details className="mt-1">
          <summary className="cursor-pointer text-neutral-400 select-none">技术细节</summary>
          <div className="font-mono text-amber-700/80 whitespace-pre-wrap break-words leading-snug mt-1">
            {run.error}
          </div>
        </details>
      </div>
    );
  }
  return (
    <div className="mt-1 p-2 rounded bg-red-50 border border-red-200 text-xs">
      <div className="text-red-800 leading-snug font-medium">
        {humanizeError(run.error)}
      </div>
      {typeof run.failedAtStep === 'number' && (
        <div className="text-neutral-500 mt-1">失败在第 {run.failedAtStep + 1} 步</div>
      )}
      <div className="mt-1 text-neutral-600">
        {diagnosticNotice(run, reportingOn)}
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer text-neutral-400 select-none">技术细节</summary>
        <div className="font-mono text-red-700/80 whitespace-pre-wrap break-words leading-snug mt-1">
          {run.error}
        </div>
      </details>
    </div>
  );
}

function missedKey(m: MissedFire): string {
  return `${m.scriptId}::${m.expectedAt}`;
}

function ScheduleHealthBanner({
  missed,
  onDismissOne,
  onDismissAll,
  onOpenScript,
}: {
  missed: MissedFire[];
  onDismissOne: (m: MissedFire) => void;
  onDismissAll: () => void;
  onOpenScript: (scriptId: string) => void;
}) {
  if (missed.length === 0) return null;
  const swDown = missed.filter(m => m.reason === 'sw_was_down').length;
  const failed = missed.filter(m => m.reason === 'attempted_failed').length;
  return (
    <div className="rounded bg-amber-50 border border-amber-300 p-2 flex flex-col gap-1.5 text-sm">
      <div className="flex items-center gap-2">
        <span className="text-amber-700 font-bold">⏰</span>
        <div className="flex-1 font-medium text-amber-900">
          有 {missed.length} 个定时任务漏跑
          {swDown > 0 && `（${swDown} 个因为 Chrome 没开`}
          {failed > 0 && `${swDown > 0 ? '、' : '（'}${failed} 个跑了但失败`}
          {(swDown > 0 || failed > 0) && '）'}
        </div>
        <button
          onClick={onDismissAll}
          className="text-amber-700 hover:text-amber-900 text-xs"
        >全部忽略</button>
      </div>
      <ul className="flex flex-col gap-0.5 text-xs">
        {missed.slice(0, 5).map(m => (
          <li key={missedKey(m)} className="flex items-center gap-2 text-amber-800">
            <button
              onClick={() => onOpenScript(m.scriptId)}
              className="font-mono whitespace-nowrap hover:underline"
            >{formatExpectedTime(m.expectedAt)}</button>
            <span className="font-medium truncate flex-1">{m.scriptName}</span>
            <span className="text-amber-600 text-xxs whitespace-nowrap">{explainReason(m)}</span>
            <button
              onClick={() => onDismissOne(m)}
              className="text-amber-500 hover:text-amber-700 text-xxs flex-shrink-0"
            >✕</button>
          </li>
        ))}
        {missed.length > 5 && (
          <li className="text-amber-600 text-xxs pl-2">…还有 {missed.length - 5} 个</li>
        )}
      </ul>
      {swDown > 0 && (
        <div className="text-xxs text-amber-700 pt-1 border-t border-amber-200">
          💡 想让定时不漏：让 Chrome 开机自启（系统设置 → 通用 → 登录项 → 加 Google Chrome），
          Chrome 启动时勾"继续浏览上次打开的网页"
        </div>
      )}
    </div>
  );
}

function LastRunFlash({
  flash,
  onDismiss,
}: {
  flash: { scriptName: string; status: 'success' | 'failed' | 'aborted'; error?: string; files: number };
  onDismiss: () => void;
}) {
  const ok = flash.status === 'success';
  const bg = ok ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200';
  const tone = ok ? 'text-green-800' : 'text-red-800';
  const icon = ok ? '✓' : '✕';
  return (
    <div className={`rounded ${bg} border p-2 flex items-start gap-2 text-sm`}>
      <span className={`${tone} font-bold flex-shrink-0`}>{icon}</span>
      <div className="flex-1 min-w-0">
        <div className={`${tone} font-medium truncate`}>
          {flash.scriptName} {ok ? `下载了 ${flash.files} 个文件` : '运行失败'}
        </div>
        {flash.error && (
          <div className="text-xs text-neutral-600 break-words mt-0.5">
            {flash.error.length > 280 ? flash.error.slice(0, 280) + '…' : flash.error}
          </div>
        )}
      </div>
      <button onClick={onDismiss} className="text-neutral-400 hover:text-neutral-600 text-xs">✕</button>
    </div>
  );
}

function RunningBanner({ state, onAbort }: { state: Extract<RunState, { running: true }>; onAbort: () => void }) {
  // starting = 队列位置已拿到、目标 tab 还在打开。这时候还没有可中止的会话，
  // 中止键先禁着（给出原因），别摆一个按了没反应的按钮。
  const starting = state.phase === 'starting';
  const phase = state.phase === 'draining' ? '等待下载完成'
    : starting ? '正在打开页面…'
    : `第 ${state.doneSteps} / ${state.totalSteps} 步`;
  return (
    <div className="rounded bg-blue-50 border border-blue-200 p-2 flex items-center gap-2 text-sm">
      <span className="inline-block w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">正在运行：{state.scriptName}</div>
        <div className="text-xs text-neutral-600">
          {phase}
          {state.downloadedFiles > 0 && ` · 已下 ${state.downloadedFiles} 个文件`}
          {state.queued > 0 && ` · 后面还有 ${state.queued} 个排队，会自动接着跑`}
        </div>
      </div>
      <button
        onClick={onAbort}
        disabled={starting}
        title={starting ? '页面还在打开，等它开始重放就能中止' : undefined}
        className="px-2 py-1 rounded bg-red-600 text-white text-xs hover:bg-red-700 disabled:bg-neutral-300 disabled:cursor-not-allowed"
      >
        中止
      </button>
    </div>
  );
}

function DetailView({
  scriptId,
  scripts,
  reportingOn,
  apiReplayEnabled,
  downloadRoot,
  onBack,
  onSave,
  onRun,
  onDelete,
}: {
  scriptId: string;
  scripts: Script[];
  reportingOn: boolean;
  apiReplayEnabled: boolean;
  /** 设置里配的下载子目录（展示用，默认 'webxport'）。 */
  downloadRoot: string;
  onBack: () => void;
  onSave: (s: Script) => void | Promise<void>;
  onRun: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void;
}) {
  const script = scripts.find((s) => s.id === scriptId);
  const [time, setTime] = useState(script?.schedule.timeOfDay ?? '');
  const [folder, setFolder] = useState(script?.archive.folderName ?? '');
  const [paramDefaults, setParamDefaults] = useState<Record<string, string>>(
    () => Object.fromEntries((script?.apiParams ?? []).map((p) => [p.name, p.default]))
  );
  const [replayMode, setReplayMode] = useState<'auto' | 'click' | 'api'>(script?.replayMode ?? 'auto');
  // 归档默认 = 脚本名，95% 不改 → 折叠成一行只读，「改」再展开输入框。
  const [editFolder, setEditFolder] = useState(false);

  useEffect(() => {
    if (script) {
      setTime(script.schedule.timeOfDay);
      setFolder(script.archive.folderName);
      setParamDefaults(Object.fromEntries((script.apiParams ?? []).map((p) => [p.name, p.default])));
      setReplayMode(script.replayMode ?? 'auto');
    }
  }, [scriptId]);

  if (!script) {
    return (
      <div className="text-sm text-neutral-500">
        脚本不存在 <button onClick={onBack} className="underline">返回</button>
      </div>
    );
  }

  const paramsDirty = (script.apiParams ?? []).some((p) => (paramDefaults[p.name] ?? p.default) !== p.default);
  const dirty =
    time !== script.schedule.timeOfDay ||
    folder !== script.archive.folderName ||
    paramsDirty ||
    replayMode !== (script.replayMode ?? 'auto');
  const dateMode = computeDateMode(script);
  // 这条会不会真的走 API（含用户在「高级:导出方式」当前选的覆盖）。日期参数/「可调」
  // 只在会走 API 时才有意义——走 click 时参数是死的，只显示"每天滚/固定"。
  const willApi = willRunApi(
    { ...script, replayMode },
    apiReplayEnabled
  );
  const editedScript: Script = {
    ...script,
    schedule: { timeOfDay: time },
    archive: { folderName: folder },
    apiParams: script.apiParams?.map((p) => ({ ...p, default: paramDefaults[p.name] ?? p.default })),
    replayMode,
  };

  // 减乱①：标题去掉店铺前缀（顶部已显示当前店铺）
  const storeLabel = script.ownerProfileLabel;
  const displayName =
    storeLabel && script.name.startsWith(storeLabel + ' ')
      ? script.name.slice(storeLabel.length + 1)
      : script.name;
  // 减乱②：只显示域名，完整链接折叠
  let displayHost = script.targetUrl;
  try { displayHost = new URL(script.targetUrl).hostname; } catch { /* 用原串 */ }

  return (
    <>
      <button onClick={onBack} className="text-xs text-neutral-500 hover:text-neutral-700 self-start">
        ← 返回
      </button>

      <div>
        <div className="text-[17px] font-semibold tracking-tight text-neutral-900">{displayName}</div>
        <details className="text-[11px] text-neutral-400 mt-0.5">
          <summary className="cursor-pointer select-none list-none">{displayHost}</summary>
          <div className="break-all mt-0.5 text-neutral-400">{script.targetUrl}</div>
        </details>
      </div>

      <DiagnosisCard script={script} apiReplayEnabled={apiReplayEnabled} />

      <div className="glass-card p-3 text-sm flex flex-col gap-2.5">
        <label className="flex items-center gap-2">
          <span className="w-16 text-neutral-500">每天</span>
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="glass-input"
          />
          {time && (
            <button onClick={() => setTime('')} className="text-xs text-neutral-500 hover:underline">
              清除
            </button>
          )}
        </label>
        {time && (
          <div className="text-[11px] text-amber-800 bg-amber-100/70 backdrop-blur rounded-xl px-2.5 py-1.5 leading-relaxed">
            ⚠ 定时仅在 Chrome <strong>开着</strong>时触发。睡前关电脑/Chrome → 早上 {time} <strong>不会跑</strong>，建议设白天。
          </div>
        )}

        {editFolder ? (
          <label className="flex items-center gap-2">
            <span className="w-16 text-neutral-500">归档</span>
            <input
              type="text"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder="子文件夹名"
              className="glass-input flex-1"
              autoFocus
            />
          </label>
        ) : (
          <div className="text-[11px] text-neutral-500 flex items-center gap-1.5">
            归档到 <span className="font-medium text-neutral-700 truncate max-w-[180px]">{folder || '(脚本名)'}</span>
            <button onClick={() => setEditFolder(true)} className="text-[#0a84ff] hover:underline shrink-0">改</button>
          </div>
        )}
        <details className="text-[11px] text-neutral-400">
          <summary className="cursor-pointer select-none list-none hover:text-neutral-500">下载位置</summary>
          <div className="break-all mt-0.5">→ Downloads/{downloadRoot}/{folder || '(待填)'}/…_{'{日期}'}.xlsx</div>
          <div className="mt-0.5">子目录可在首页「设置」里改；每次跑完的真实文件路径见下方「运行历史」。</div>
        </details>
      </div>

      {script.apiChains && script.apiChains.length > 0 && (
        <details className="text-xs text-neutral-500">
          <summary className="cursor-pointer">高级：导出方式</summary>
          <div className="mt-2 flex flex-col gap-2">
            {([
              { v: 'auto', t: '自动（推荐）', d: '已验证平台秒级导出、AI 可调任意日期；新平台稳妥重放你录的操作。' },
              { v: 'click', t: '跟随当前登录的店 / 更稳', d: '一个 Chrome 切多家店、或自动模式老失败时用。重放你录的点击操作，导当前登录那家店、避开反爬——代价是 AI 不能指定任意日期。' },
              { v: 'api', t: '试 API 直连（秒级 + 任意日期）', d: '新平台想要秒级 + AI 任意日期时手动试。不是所有平台都支持，失败会自动退回重放。' },
            ] as const).map((o) => (
              <label key={o.v} className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="replayMode"
                  checked={replayMode === o.v}
                  onChange={() => setReplayMode(o.v)}
                  className="mt-0.5"
                />
                <span className="flex-1">
                  <span className="font-medium text-neutral-800">{o.t}</span>
                  <span className="block text-neutral-500 mt-0.5">{o.d}</span>
                </span>
              </label>
            ))}
          </div>
        </details>
      )}

      <details className="text-xs text-neutral-500">
        <summary className="cursor-pointer">
          录制步骤（{script.steps.length}）
          <span className="ml-2 text-neutral-400">点开看每一步</span>
        </summary>
        <ol className="mt-2 flex flex-col gap-1 list-none">
          {script.steps.map((step, i) => (
            <StepRow key={i} index={i} step={step} />
          ))}
        </ol>
      </details>

      {/* 任意日期 / 疑似可调：显示日期编辑器（设滚动默认值）。
          只在「这条会走 API」时显示——走 click 时日期参数是死的，显示它误导用户（compass 那种）。 */}
      {willApi && (dateMode === 'flexible' || dateMode === 'unknown') && script.apiParams && script.apiParams.length > 0 && (
        <details open className="text-xs text-neutral-500">
          <summary className="cursor-pointer">
            可调参数（{script.apiParams.length}）
            <span className={`ml-2 ${dateMode === 'flexible' ? 'text-emerald-600' : 'text-amber-600'}`}>
              {dateMode === 'flexible' ? 'AI 可传入' : '疑似可调'}
            </span>
          </summary>
          {dateMode === 'unknown' && (
            <div className="mt-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-relaxed">
              还没确认能不能让 AI 任意调日期——<strong>先点「立即运行」跑一次</strong>，跑成功就坐实可调。
            </div>
          )}
          <div className="mt-1 mb-2 text-[11px] text-neutral-400 leading-relaxed">
            默认值是<strong>相对日期</strong>（每天自动滚动），不是录制时那一天。改完点下面「保存」。
          </div>
          <div className="mt-2 flex flex-col gap-1">
            {script.apiParams.map((p, i) => (
              <ApiParamRow
                key={i}
                param={p}
                value={paramDefaults[p.name] ?? p.default}
                onChange={(v) => setParamDefaults((d) => ({ ...d, [p.name]: v }))}
              />
            ))}
          </div>
        </details>
      )}

      {/* rolling / fixed / click-only 的日期说明已由顶部 DiagnosisCard 统一承载，
          这里不再重复出绿/黄框（避免"前两个太长太绕"）。flexible/unknown 的可调参数
          编辑器是功能性的、保留在上面。 */}

      <div className="flex gap-2">
        <button
          disabled={!dirty}
          onClick={() => onSave(editedScript)}
          className="flex-1 px-3 py-1.5 rounded bg-blue-600 text-white text-sm disabled:bg-neutral-300"
        >
          保存{dirty ? ' ●' : ''}
        </button>
        <button
          // 跑之前先把未保存的改动存了——否则跑的是存储里的旧默认（改了日期没点保存就跑 = 用旧日期）。
          onClick={async () => { if (dirty) await onSave(editedScript); await onRun(script.id); }}
          className="flex-1 px-3 py-1.5 rounded bg-emerald-600 text-white text-sm hover:bg-emerald-700"
        >
          立即运行
        </button>
      </div>

      {script.apiChains && script.apiChains.length > 0 && (
        <details className="text-xs text-neutral-500">
          <summary className="cursor-pointer">
            捕获的 API 链路（{script.apiChains.length}）
            <span className="ml-2 text-emerald-600">v0.2 API 模式</span>
          </summary>
          <div className="mt-2 flex flex-col gap-3">
            {script.apiChains.map((chain, i) => (
              <ApiChainCard key={i} chain={chain} />
            ))}
          </div>
        </details>
      )}

      <details className="text-xs text-neutral-500">
        <summary className="cursor-pointer">运行历史（{script.runs.length}）</summary>
        {script.runs.length === 0 && (
          <div className="mt-2 text-neutral-400">还没有运行过</div>
        )}
        <ul className="mt-2 flex flex-col gap-1">
          {script.runs.map((r, i) => (
            <RunHistoryRow key={i} run={r} reportingOn={reportingOn} />
          ))}
        </ul>
      </details>

      <div className="flex items-center gap-3 self-start">
        <button
          onClick={() => downloadSingleScript(script)}
          className="text-xs text-blue-600 hover:underline"
        >
          📤 导出 JSON
        </button>
        <button
          onClick={() => {
            if (confirm(`删除脚本「${script.name}」？`)) onDelete(script.id);
          }}
          className="text-xs text-red-600 hover:underline"
        >
          删除脚本
        </button>
      </div>
    </>
  );
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** 「复制 AI 调用说明」按钮——动态拼一段 Markdown，告诉用户的 AI agent 怎么用
 *  webXport MCP 调他自己录的脚本。粘到 Claude Code / Cursor / 龙虾 都能直接用。 */
function CopyAiPromptButton({ scripts }: { scripts: Script[] }) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle');
  async function handleClick() {
    try {
      const text = buildAiPrompt(scripts);
      await navigator.clipboard.writeText(text);
      setState('copied');
      setTimeout(() => setState('idle'), 2000);
    } catch (e) {
      console.error('[ai-prompt] clipboard failed:', e);
      setState('error');
      setTimeout(() => setState('idle'), 2000);
    }
  }
  return (
    <button
      onClick={handleClick}
      className={`text-xs hover:underline whitespace-nowrap ${
        state === 'copied' ? 'text-emerald-600' :
        state === 'error' ? 'text-red-600' :
        'text-blue-600'
      }`}
      title="复制一段说明给你的 AI（Claude Code / Cursor / 龙虾 等），它就知道怎么调你录的脚本了"
    >
      {state === 'copied' ? '✓ 已复制 · 粘给 AI' :
       state === 'error' ? '✗ 复制失败' :
       '📋 给 AI 用的说明'}
    </button>
  );
}

function StepRow({ index, step }: { index: number; step: Step }) {
  const icon =
    step.kind === 'click' ? '👆' : step.kind === 'input' ? '⌨️' : step.kind === 'read-table' ? '📄' : '⏱';
  return (
    <li className="border-l-2 border-neutral-200 pl-2 py-0.5">
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-neutral-400 w-5 text-right">{index + 1}</span>
        <span>{icon}</span>
        <span className="text-neutral-700 break-all">{describeStep(step)}</span>
      </div>
    </li>
  );
}

function describeStep(step: Step): string {
  if (step.kind === 'wait') {
    return `等待 ${step.reason === 'mutation-quiet' ? 'DOM 稳定' : '网络空闲'}（最多 ${step.timeoutMs}ms）`;
  }
  const target = humanTargetName(step.selector);
  if (step.kind === 'click') return `点击 ${target}`;
  if (step.kind === 'read-table') {
    return `读取数据表 ${target} → 交 AI 解析${step.maxPages && step.maxPages > 1 ? `（翻页最多 ${step.maxPages} 页）` : ''}`;
  }
  const valuePreview = step.value.length > 30 ? step.value.slice(0, 30) + '…' : step.value;
  return `在 ${target} 输入「${valuePreview}」`;
}

/** Best-effort 人类可读的元素标识。优先级：文本 > 常见属性 > 标签名 */
function humanTargetName(sel: SelectorBundle): string {
  const text = sel.textContent?.trim();
  if (text && text.length > 0 && text.length <= 40) return `「${text}」`;
  if (text && text.length > 40) return `「${text.slice(0, 40)}…」`;
  const attrs = sel.attributes;
  for (const key of ['aria-label', 'placeholder', 'title', 'name', 'id']) {
    if (attrs[key]) return `${sel.tagName.toLowerCase()}[${key}="${attrs[key]}"]`;
  }
  return `<${sel.tagName.toLowerCase()}>`;
}

function RunHistoryRow({ run, reportingOn }: { run: RunResult; reportingOn: boolean }) {
  const color =
    run.status === 'success' ? 'text-emerald-600'
      : run.status === 'aborted' ? 'text-amber-600'
        : 'text-red-600';
  const when = new Date(run.startedAt);
  const stamp = `${pad2(when.getMonth() + 1)}-${pad2(when.getDate())} ${pad2(when.getHours())}:${pad2(when.getMinutes())}`;
  const dur = Math.round((run.endedAt - run.startedAt) / 1000);
  return (
    <li className="border-l-2 border-neutral-200 pl-2">
      <div className="flex justify-between items-center">
        <span className="font-mono text-neutral-700">{stamp}</span>
        <span className="text-neutral-400">{dur}s</span>
      </div>
      <div className={color}>{describeRun(run)}</div>
      <FileList run={run} />
      <FailureDetail run={run} reportingOn={reportingOn} />
    </li>
  );
}

/** 这次 run 下载文件的落点。downloadedPaths（chrome.downloads 查回的真实绝对路径）
 *  优先；老记录没有就退回展示相对路径（相对 Chrome 下载目录）。 */
function FileList({ run }: { run: RunResult }) {
  const files = run.downloadedPaths?.length ? run.downloadedPaths : run.downloadedFiles;
  if (files.length === 0) return null;
  return (
    <details className="mt-0.5">
      <summary className="cursor-pointer text-neutral-400 select-none">文件位置（{files.length}）</summary>
      <ul className="mt-0.5 flex flex-col gap-0.5">
        {files.map((f, i) => (
          <li key={i} className="font-mono text-neutral-500 break-all leading-snug">{f}</li>
        ))}
      </ul>
    </details>
  );
}

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

function DiagnosisCard({ script, apiReplayEnabled }: { script: Script; apiReplayEnabled: boolean }) {
  const [copied, setCopied] = useState(false);
  // 读表脚本本就无需下载链路——不套"没捕获下载链路/重录走到下载"那套下载录制警告,
  // 它是合法的读页面数据脚本、不是坏掉的下载录制。换读表语汇。
  if (isReadTableScript(script)) {
    return (
      <div className="border rounded p-3 bg-sky-50 border-sky-300 text-sky-900 flex flex-col gap-1">
        <div className="font-medium text-sm">📄 读取页面数据的脚本</div>
        <div className="text-xs mt-1 leading-relaxed">
          录制时标了要读的表格。直接点「立即运行」，就把页面上看到的这些数据抓下来、交给 AI 去看。
        </div>
      </div>
    );
  }
  const d = diagnoseScript(script, apiReplayEnabled);
  const cls =
    d.level === 'success' ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
      : d.level === 'warning' ? 'bg-amber-50 border-amber-300 text-amber-900'
        : 'bg-red-50 border-red-300 text-red-900';
  return (
    <div className={`border rounded p-3 flex flex-col gap-1 ${cls}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="font-medium text-sm">{d.title}</div>
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(buildDiagnosticDump(script));
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              setCopied(false);
            }
          }}
          className="text-[10px] px-1.5 py-0.5 rounded border border-current opacity-70 hover:opacity-100 shrink-0"
          title="把链路结构 + 参数信息复制到剪贴板，发给开发者排查"
        >
          {copied ? '✓ 已复制' : '📋 复制诊断'}
        </button>
      </div>
      {d.bullets.length > 0 && (
        <ul className="text-xs flex flex-col gap-1 mt-1">
          {d.bullets.map((b, i) => <li key={i}>{b}</li>)}
        </ul>
      )}
    </div>
  );
}

/** 把 script 的关键诊断信息序列化成可粘贴的文本，给「DevTools 被禁用」
 *  的指纹浏览器用户用——他们 ctrl-C 不到 console，靠这个按钮一键复制。 */
function buildDiagnosticDump(script: Script): string {
  const lines: string[] = [];
  lines.push(`# webXport 诊断信息`);
  lines.push(`脚本: ${script.name}`);
  lines.push(`URL: ${script.targetUrl}`);
  lines.push(`归属 Profile: ${script.ownerProfileLabel ?? '(空)'}`);
  lines.push(`步骤数: ${script.steps.length}`);
  lines.push(`链路数: ${script.apiChains?.length ?? 0}`);
  lines.push('');
  (script.apiChains ?? []).forEach((c, i) => {
    lines.push(`--- chain ${i + 1} (confidence=${c.confidence}) ---`);
    lines.push(`download: ${c.downloadFilename}`);
    lines.push(`reasons: ${c.reasons.join(' | ')}`);
    dumpReq(lines, 'submit', c.submit);
    if (c.polls.length === 0) {
      lines.push(`polls: (无)`);
    } else {
      c.polls.forEach((p, j) => dumpReq(lines, `poll[${j}]`, p));
    }
    dumpReq(lines, 'final', c.final);
    lines.push('');
  });
  lines.push(`apiParams: ${JSON.stringify(script.apiParams ?? [], null, 2)}`);
  lines.push('');
  // 所有 POST 摘要——当 chain 漏掉关键 submit 时，从这里能看到真正抓到了哪些 POST。
  // 用于定位"createTask 是否被抓到 + 是否有响应体"之类的问题。
  const dbg = script._debugPosts ?? [];
  if (dbg.length > 0) {
    lines.push(`--- 所有 POST (${dbg.length}) ---`);
    const t0 = dbg[0]?.startedAt ?? 0;
    for (const p of dbg) {
      const dt = ((p.startedAt - t0) / 1000).toFixed(2);
      lines.push(`[+${dt}s] POST ${p.status ?? '?'} ${p.url}`);
      if (p.bodySnippet) lines.push(`  req: ${p.bodySnippet}`);
      if (p.respSnippet) lines.push(`  resp: ${p.respSnippet}`);
      else if (p.respOmitted) lines.push(`  resp: <skipped: ${p.respOmitted}>`);
    }
    lines.push('');
  }
  const last = script.runs[0];
  if (last) {
    lines.push(`最近运行: ${new Date(last.startedAt).toLocaleString()} status=${last.status}`);
    if (last.error) lines.push(`  error: ${last.error.slice(0, 500)}`);
  }
  return lines.join('\n');
}

function dumpReq(lines: string[], label: string, req: CapturedRequest | undefined): void {
  if (!req) {
    lines.push(`${label}: (无)`);
    return;
  }
  lines.push(`${label}: ${req.method} ${req.url}`);
  lines.push(`  resp: status=${req.responseStatus ?? '?'} ct=${req.responseContentType ?? '?'} len=${req.responseContentLength ?? '?'}`);
  if (req.bodyText) {
    const body = req.bodyText.length > 500
      ? req.bodyText.slice(0, 500) + `… (truncated, total ${req.bodyText.length})`
      : req.bodyText;
    lines.push(`  req body: ${body}`);
  }
  // 响应体（MAIN-world fetch-interceptor 抓的）：JSON/text 截 500，binary 标记原因
  if (req.responseBodyText) {
    const text = req.responseBodyText;
    const shown = text.length > 500 ? text.slice(0, 500) + `… (cut, total ${text.length})` : text;
    const truncated = req.responseBodyTruncated ? ' [16KB-capped]' : '';
    lines.push(`  resp body${truncated}: ${shown}`);
  } else if (req.responseBodyOmitted) {
    lines.push(`  resp body: <skipped: ${req.responseBodyOmitted}>`);
  }
  const interesting = pickInterestingHeaders(req.requestHeaders);
  if (interesting.length > 0) {
    lines.push(`  headers: ${interesting.join(' ; ')}`);
  }
}

/** 请求头筛选 + 脱敏：cookie / authorization / bearer / set-cookie 一律打码（保留头名）；
 *  长度 > 80 的值也截断（避免完整签名泄漏）；只挑跟链路诊断有关的关键头 + 自定义 X-* 头。 */
function pickInterestingHeaders(headers: CapturedRequest['requestHeaders']): string[] {
  if (!headers) return [];
  const SENSITIVE = /^(cookie|set-cookie|authorization|proxy-authorization)$/i;
  const KEEP = /^(content-type|accept|origin|referer|x-.+)$/i;
  const out: string[] = [];
  for (const h of headers) {
    const name = h.name.toLowerCase();
    if (SENSITIVE.test(name)) {
      out.push(`${h.name}=<REDACTED>`);
      continue;
    }
    if (!KEEP.test(name)) continue;
    let value = h.value ?? '';
    if (value.length > 80) value = value.slice(0, 80) + `…(${value.length})`;
    out.push(`${h.name}=${value}`);
  }
  return out;
}

type DateExprMode = 'yesterday' | 'today' | 'ndago' | 'fixed';

function exprMode(expr: string): DateExprMode {
  if (expr === 'today') return 'today';
  if (expr === 'yesterday') return 'yesterday';
  if (/^\d+d_ago$/.test(expr)) return 'ndago';
  if (/^\d{4}-\d{2}-\d{2}$/.test(expr)) return 'fixed';
  return 'yesterday';
}

function ndagoCount(expr: string): number {
  const m = expr.match(/^(\d+)d_ago$/);
  return m ? parseInt(m[1], 10) : 2;
}

/** 给可调参数的英文名配个中文显示名（英文名仍是 AI 调用时用的真名，保留小字）。 */
function humanizeParamName(name: string): string {
  const map: Record<string, string> = {
    begin_date: '开始日期', start_date: '开始日期',
    end_date: '结束日期', date: '日期',
  };
  if (map[name]) return map[name];
  const dn = name.match(/^date_(\d+)$/);
  if (dn) return `日期 ${dn[1]}`;
  return name;
}

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 切换模式时给一个合理的新默认表达式。 */
function defaultForMode(mode: DateExprMode, prev: string): string {
  switch (mode) {
    case 'yesterday': return 'yesterday';
    case 'today': return 'today';
    case 'ndago': return `${ndagoCount(prev) || 2}d_ago`;
    case 'fixed': return /^\d{4}-\d{2}-\d{2}$/.test(prev) ? prev : fmtDate(new Date());
  }
}

function ApiParamRow({ param, value, onChange }: { param: ApiParam; value: string; onChange: (v: string) => void }) {
  const mode = exprMode(value);
  const preview = fmtDate(resolveExpression(value));
  return (
    <div className="border rounded px-2 py-1 flex flex-col gap-1 text-xxs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="font-medium text-neutral-800">
            {humanizeParamName(param.name)}
            <span className="ml-1 font-mono text-[10px] font-normal text-neutral-400">{param.name}</span>
          </span>
          <span className="text-neutral-400">
            录制时 <span className="font-mono">{humanizeDateSample(param.sample, param.type)}</span>
          </span>
        </div>
        <div className="flex items-center gap-1">
          <select
            value={mode}
            onChange={(e) => onChange(defaultForMode(e.target.value as DateExprMode, value))}
            className="border rounded px-1 py-0.5 bg-white"
          >
            <option value="yesterday">昨天</option>
            <option value="today">今天</option>
            <option value="ndago">N 天前</option>
            <option value="fixed">指定日期</option>
          </select>
          {mode === 'ndago' && (
            <input
              type="number"
              min={1}
              value={ndagoCount(value)}
              onChange={(e) => onChange(`${Math.max(1, parseInt(e.target.value, 10) || 1)}d_ago`)}
              className="w-12 border rounded px-1 py-0.5"
            />
          )}
          {mode === 'fixed' && (
            <input
              type="date"
              value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : preview}
              onChange={(e) => e.target.value && onChange(e.target.value)}
              className="border rounded px-1 py-0.5"
            />
          )}
        </div>
      </div>
      <div className="text-emerald-700">
        → 今天跑 = <span className="font-mono">{preview}</span>
        {mode !== 'fixed' && <span className="text-neutral-400">（每天自动滚动）</span>}
      </div>
    </div>
  );
}

/** Format a recorded sample (any of our internal date types) as YYYY-MM-DD
 *  for the param row UI. Falls back to raw value on parse failure. */
function humanizeDateSample(sample: string, type: ApiParam['type']): string {
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(sample)) return sample;
  if (type === 'date_slash' && /^\d{4}\/\d{2}\/\d{2}$/.test(sample)) return sample.replace(/\//g, '-');
  if (type === 'date_yyyymmdd' && /^\d{8}$/.test(sample)) {
    return `${sample.slice(0, 4)}-${sample.slice(4, 6)}-${sample.slice(6, 8)}`;
  }
  if (type === 'date_unix_ms' && /^\d{13}$/.test(sample)) {
    const d = new Date(parseInt(sample, 10));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  }
  if (type === 'date_unix_s' && /^\d{10}$/.test(sample)) {
    const d = new Date(parseInt(sample, 10) * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  }
  return sample;
}

function ApiChainCard({ chain }: { chain: ApiChain }) {
  const confColors = {
    high: 'bg-emerald-50 text-emerald-700 border-emerald-300',
    medium: 'bg-amber-50 text-amber-700 border-amber-300',
    low: 'bg-neutral-50 text-neutral-600 border-neutral-300',
  };
  return (
    <div className="border rounded p-2 flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-neutral-700 truncate">📦 {chain.downloadFilename}</span>
        <span className={`px-2 py-0.5 rounded text-xxs border ${confColors[chain.confidence]}`}>{chain.confidence}</span>
      </div>
      {chain.submit && (
        <ApiCallRow label="① submit" req={chain.submit} />
      )}
      {chain.polls.length > 0 && (
        <ApiCallRow label={chain.polls.length > 1 ? `② poll ×${chain.polls.length}` : '② poll'} req={chain.polls[0]} />
      )}
      <ApiCallRow label="③ final" req={chain.final} highlight />
    </div>
  );
}

function ApiCallRow({ label, req, highlight }: { label: string; req: CapturedRequest; highlight?: boolean }) {
  let host = '';
  let path = '';
  try {
    const u = new URL(req.url);
    host = u.host;
    path = u.pathname + (u.search.slice(0, 50));
  } catch {
    path = req.url.slice(0, 100);
  }
  const hasBody = !!req.bodyText || !!req.bodyFormData;
  return (
    <div className={`text-xxs ${highlight ? 'text-neutral-800' : 'text-neutral-600'}`}>
      <div>
        <span className="font-mono">{label}</span>{' '}
        <span className="inline-block px-1 rounded bg-neutral-200 text-neutral-700 font-mono">{req.method}</span>{' '}
        <span className="text-neutral-500">{host}</span>
        <span className="font-mono break-all">{path}</span>
        {req.responseContentType && (
          <span className="ml-1 text-neutral-400">[{req.responseContentType.split(';')[0]}]</span>
        )}
      </div>
      {hasBody && (
        <details className="mt-1 ml-3">
          <summary className="text-neutral-500 cursor-pointer select-none">body</summary>
          <pre className="font-mono text-xxs bg-neutral-50 border border-neutral-200 p-1 rounded mt-1 break-all whitespace-pre-wrap overflow-auto max-h-40">
            {req.bodyText ?? JSON.stringify(req.bodyFormData, null, 2)}
          </pre>
        </details>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// v0.3.2 license walls — 用户必须登录 + 在试用/付费期内才能进 popup 主界面
// ─────────────────────────────────────────────────────────────────────

function LoginWall({ onLogin }: { onLogin: () => void }) {
  return (
    <div className="flex flex-col items-center text-center py-8 gap-4">
      <div className="text-5xl">🔒</div>
      <div>
        <h2 className="text-base font-semibold text-neutral-900">请先登录 webXport</h2>
        <p className="text-xs text-neutral-500 mt-1.5 leading-relaxed">
          邮箱登录后立刻能用——脚本绑定到你的账号上，
          <br />换电脑 / 换 Chrome 也能继续跑。
        </p>
      </div>
      <button
        onClick={onLogin}
        className="w-full px-4 py-2.5 rounded-full bg-red-600 text-white text-sm font-medium hover:bg-red-700 shadow-lg shadow-red-600/20"
      >
        去网站登录
      </button>
      <p className="text-xxs text-neutral-400 leading-relaxed">
        会打开新标签页 · 邮箱收一封带链接的邮件 · 点链接自动登录回来
      </p>
    </div>
  );
}

function TrialExpiredWall({
  email,
  hasSchedules,
  onPurchase,
  onLogout,
}: {
  email: string;
  /** 名下有定时脚本时才提一句——这面墙是到期用户唯一会看到的界面，
   *  定时任务停了必须在这儿说清楚，不然就是「莫名其妙不工作了」。 */
  hasSchedules: boolean;
  onPurchase: () => void;
  onLogout: () => void;
}) {
  return (
    <div className="flex flex-col items-center text-center py-6 gap-4">
      <div className="text-5xl">⏰</div>
      <div>
        <h2 className="text-base font-semibold text-neutral-900">7 天试用已结束</h2>
        <p className="text-xs text-neutral-500 mt-1.5 leading-relaxed">
          继续使用两种开通方式
          <br /><strong className="text-neutral-700">{MONTHLY_LABEL}</strong>，或 <strong className="text-neutral-700">¥{LIFETIME_PRICE} 一次买断</strong>（永久解锁所有功能）
        </p>
        {hasSchedules && (
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 mt-2.5 leading-relaxed">
            你的定时任务也停了。买断之后它们会自己接着跑，不用你重新设置。
          </p>
        )}
      </div>
      <button
        onClick={onPurchase}
        className="w-full px-4 py-3 rounded-full bg-amber-500 text-white text-sm font-semibold hover:bg-amber-600 shadow-lg shadow-amber-500/30"
      >
        去开通：{PRICING_SUMMARY}
      </button>
      <div className="text-xs text-neutral-400">已登录：{email}</div>
      <button
        onClick={onLogout}
        className="text-xxs text-neutral-400 underline hover:text-neutral-600"
      >
        换个账号
      </button>
    </div>
  );
}

function NetworkErrorWall({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center text-center py-8 gap-4">
      <div className="text-5xl">📡</div>
      <div>
        <h2 className="text-base font-semibold text-neutral-900">这次没连上服务器</h2>
        <p className="text-xs text-neutral-500 mt-1.5 leading-relaxed">
          你已经录好的脚本、定时任务、AI 调用都不受影响，
          <br />它们按上次拿到的授权照常跑。
          <br />多半是网络卡了一下，点重试通常就好。
        </p>
        <p className="text-[11px] text-neutral-400 mt-2 leading-relaxed">
          还是不行：在浏览器打开 webxport.cn 看看能不能开。
          <br />页面能开、这里还连不上，多半是代理或者 VPN 把它拦了。
        </p>
      </div>
      <button
        onClick={onRetry}
        className="w-full px-4 py-2.5 rounded-full bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800"
      >
        重试
      </button>
    </div>
  );
}

function InvalidLicenseWall({
  reason,
  onRelogin,
}: {
  reason: string;
  onRelogin: () => void;
}) {
  return (
    <div className="flex flex-col items-center text-center py-8 gap-4">
      <div className="text-5xl">⚠️</div>
      <div>
        <h2 className="text-base font-semibold text-neutral-900">登录验证失败</h2>
        <p className="text-xs text-neutral-500 mt-1.5">{reason}</p>
      </div>
      <button
        onClick={onRelogin}
        className="w-full px-4 py-2.5 rounded-full bg-red-600 text-white text-sm font-medium hover:bg-red-700"
      >
        重新登录
      </button>
    </div>
  );
}
