import { useEffect, useState } from 'react';
import type { Script, RunResult, ApiChain, ApiParam, CapturedRequest } from '../shared/types';
import { diagnoseScript } from './diagnose';
import type { RunState, LicenseStatusWire, SettingsWire } from '../shared/messages';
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
  applyLicense,
  clearLicense,
  getSettings,
  setSettings,
  type RecordingState,
} from './api';

type View =
  | { kind: 'home' }
  | { kind: 'detail'; scriptId: string };

export function App() {
  const [view, setView] = useState<View>({ kind: 'home' });
  const [scripts, setScripts] = useState<Script[]>([]);
  const [rec, setRec] = useState<RecordingState>({ recording: false });
  const [run, setRun] = useState<RunState>({ running: false });
  const [license, setLicense] = useState<LicenseStatusWire | null>(null);
  const [settings, setSettingsState] = useState<SettingsWire | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const [s, r, rs, lc, st] = await Promise.all([
        listScripts(), getRecordingState(), getRunState(), getLicense(), getSettings(),
      ]);
      setScripts(s);
      setRec(r);
      setRun(rs);
      setLicense(lc);
      setSettingsState(st);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="p-3 flex flex-col gap-3">
      <Header />
      <LicenseBar
        status={license}
        onApply={async (lic) => {
          const next = await applyLicense(lic);
          setLicense(next);
        }}
        onClear={async () => {
          const next = await clearLicense();
          setLicense(next);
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
          onStartRecording={async (name) => {
            try {
              const tabId = await getActiveTabId();
              if (tabId == null) throw new Error('找不到当前 tab');
              await beginRecording(tabId, name);
              window.close();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          onOpen={(id) => setView({ kind: 'detail', scriptId: id })}
        />
      )}

      {view.kind === 'detail' && (
        <DetailView
          scriptId={view.scriptId}
          scripts={scripts}
          onBack={() => setView({ kind: 'home' })}
          onSave={async (s) => {
            try { await updateScript(s); await refresh(); }
            catch (e) { setError((e as Error).message); }
          }}
          onRun={async (id) => {
            try { await runScript(id); }
            catch (e) { setError((e as Error).message); }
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

function LicenseBar({
  status,
  onApply,
  onClear,
}: {
  status: LicenseStatusWire | null;
  onApply: (license: string) => Promise<void>;
  onClear: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const tone = !status ? 'neutral'
    : status.kind === 'active' ? 'active'
      : status.kind === 'unactivated' ? 'neutral'
        : 'expired';

  const colorMap = {
    active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    expired: 'bg-red-50 text-red-700 border-red-200',
    neutral: 'bg-neutral-50 text-neutral-600 border-neutral-200',
  };

  const showClear = status?.kind === 'active' || status?.kind === 'expired' || status?.kind === 'invalid';

  return (
    <div className={`border rounded text-xs ${colorMap[tone]}`}>
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-2 py-1 flex items-center gap-2"
      >
        <span className="flex-1 text-left">{licenseSummary(status)}</span>
        <span className="opacity-60">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && (
        <div className="px-2 pb-2 flex flex-col gap-2 border-t border-current/20 pt-2">
          {status?.kind === 'active' && status.expiresAt && (
            <div className="text-neutral-700">
              到期：{new Date(status.expiresAt).toISOString().slice(0, 10)}
              {status.stale && '（离线模式，下次联网会重验）'}
            </div>
          )}
          {status?.kind === 'invalid' && (
            <div className="text-red-600">原因：{status.reason}</div>
          )}
          <input
            value={input}
            onChange={(e) => setInput(e.target.value.toUpperCase())}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            className="font-mono text-xs border rounded p-1 bg-white text-neutral-800 tracking-wider text-center"
          />
          {err && <div className="text-red-600">{err}</div>}
          <div className="flex gap-1">
            <button
              disabled={!input.trim() || busy}
              onClick={async () => {
                setBusy(true);
                setErr(null);
                try {
                  await onApply(input.trim());
                  setInput('');
                  setExpanded(false);
                } catch (e) {
                  setErr((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              className="flex-1 px-2 py-1 rounded bg-blue-600 text-white disabled:bg-neutral-300"
            >
              {busy ? '校验中…' : '激活'}
            </button>
            {showClear && (
              <button
                disabled={busy}
                onClick={async () => {
                  await onClear();
                  setExpanded(false);
                }}
                className="px-2 py-1 rounded border border-neutral-300 hover:bg-neutral-50"
              >
                清除
              </button>
            )}
          </div>
          <div className="text-neutral-500">
            没有激活码？去 <a href="http://39.105.33.77:8080/login" target="_blank" rel="noreferrer" className="underline">webxport.cn</a> 登录后开始 14 天免费试用。
          </div>
        </div>
      )}
    </div>
  );
}

function licenseSummary(status: LicenseStatusWire | null): string {
  if (!status) return '加载中…';
  switch (status.kind) {
    case 'unactivated': return '未激活 · 点开粘贴激活码';
    case 'active': return status.expiresAt ? `已激活 · 还有 ${status.daysLeft} 天` : '已激活';
    case 'expired': return '激活码已过期 — 点开续费';
    case 'invalid': return `激活码失效：${status.reason}`;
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
                帮我们快速适配新平台。仅传脱敏的请求结构（域名、路径、字段名）+ 最近 80 行扩展日志；
                <strong>不传请求 body 内容、不传数据、不传账号信息</strong>。
              </span>
            </span>
          </label>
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
    <div className="rounded bg-amber-50 border border-amber-300 p-2 flex items-center gap-2 text-sm">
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
  );
}

function HomeView({
  scripts,
  onStartRecording,
  onOpen,
}: {
  scripts: Script[];
  onStartRecording: (name: string) => void;
  onOpen: (id: string) => void;
}) {
  const [name, setName] = useState('');

  return (
    <>
      <div className="flex gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="新脚本名称（如：千帆笔记）"
          className="flex-1 border rounded px-2 py-1 text-sm"
        />
        <button
          disabled={!name.trim()}
          onClick={() => {
            onStartRecording(name.trim());
            setName('');
          }}
          className="px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:bg-neutral-300"
        >
          开始录制
        </button>
      </div>

      <div className="flex flex-col gap-1">
        <div className="text-xs text-neutral-500">已保存脚本（{scripts.length}）</div>
        {scripts.length === 0 && (
          <div className="text-sm text-neutral-400 py-4 text-center">还没有脚本，先去录一个</div>
        )}
        {scripts.map((s) => (
          <ScriptRow key={s.id} script={s} onOpen={() => onOpen(s.id)} />
        ))}
      </div>
    </>
  );
}

function ScriptRow({ script, onOpen }: { script: Script; onOpen: () => void }) {
  return (
    <button
      onClick={onOpen}
      className="text-left border rounded p-2 hover:bg-neutral-100 flex flex-col gap-1"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium truncate">{script.name}</span>
        <ScheduleBadge time={script.schedule.timeOfDay} />
      </div>
      <div className="text-xs text-neutral-500 truncate">
        {script.steps.length} 步 · {hostnameOf(script.targetUrl)}
      </div>
      {script.runs[0] && <LastRunBadge run={script.runs[0]} />}
    </button>
  );
}

function ScheduleBadge({ time }: { time: string }) {
  if (!time) return <span className="text-xs text-neutral-400">未定时</span>;
  return <span className="text-xs text-blue-600">每天 {time}</span>;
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
  if (run.status === 'success') return `成功，${run.downloadedFiles.length} 个文件`;
  if (run.status === 'aborted') return '已中止';
  return `失败 — ${run.error?.slice(0, 40) ?? ''}`;
}

function RunningBanner({ state, onAbort }: { state: Extract<RunState, { running: true }>; onAbort: () => void }) {
  const phase = state.phase === 'draining' ? '等待下载完成' : `第 ${state.doneSteps} / ${state.totalSteps} 步`;
  return (
    <div className="rounded bg-blue-50 border border-blue-200 p-2 flex items-center gap-2 text-sm">
      <span className="inline-block w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
      <div className="flex-1 min-w-0">
        <div className="font-medium truncate">正在运行：{state.scriptName}</div>
        <div className="text-xs text-neutral-600">
          {phase}
          {state.downloadedFiles > 0 && ` · 已下 ${state.downloadedFiles} 个文件`}
        </div>
      </div>
      <button
        onClick={onAbort}
        className="px-2 py-1 rounded bg-red-600 text-white text-xs hover:bg-red-700"
      >
        中止
      </button>
    </div>
  );
}

function DetailView({
  scriptId,
  scripts,
  onBack,
  onSave,
  onRun,
  onDelete,
}: {
  scriptId: string;
  scripts: Script[];
  onBack: () => void;
  onSave: (s: Script) => void;
  onRun: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const script = scripts.find((s) => s.id === scriptId);
  const [time, setTime] = useState(script?.schedule.timeOfDay ?? '');
  const [folder, setFolder] = useState(script?.archive.folderName ?? '');

  useEffect(() => {
    if (script) {
      setTime(script.schedule.timeOfDay);
      setFolder(script.archive.folderName);
    }
  }, [scriptId]);

  if (!script) {
    return (
      <div className="text-sm text-neutral-500">
        脚本不存在 <button onClick={onBack} className="underline">返回</button>
      </div>
    );
  }

  const dirty = time !== script.schedule.timeOfDay || folder !== script.archive.folderName;

  return (
    <>
      <button onClick={onBack} className="text-xs text-neutral-500 hover:text-neutral-700 self-start">
        ← 返回
      </button>

      <div>
        <div className="text-base font-semibold">{script.name}</div>
        <div className="text-xs text-neutral-500 break-all">{script.targetUrl}</div>
      </div>

      <DiagnosisCard script={script} />

      <div className="text-sm flex flex-col gap-2">
        <label className="flex items-center gap-2">
          <span className="w-20 text-neutral-500">每天</span>
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="border rounded px-2 py-1 text-sm"
          />
          {time && (
            <button onClick={() => setTime('')} className="text-xs text-neutral-500 hover:underline">
              清除
            </button>
          )}
        </label>

        <label className="flex items-center gap-2">
          <span className="w-20 text-neutral-500">归档</span>
          <input
            type="text"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="子文件夹名"
            className="flex-1 border rounded px-2 py-1 text-sm"
          />
        </label>
        <div className="text-xs text-neutral-400 ml-22">
          下载到 Downloads/webxport/{folder || '(待填)'}/{folder || '(待填)'}_{'{日期}'}.xlsx
        </div>
      </div>

      <div className="flex gap-2">
        <button
          disabled={!dirty}
          onClick={() => onSave({ ...script, schedule: { timeOfDay: time }, archive: { folderName: folder } })}
          className="flex-1 px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:bg-neutral-300"
        >
          保存
        </button>
        <button
          onClick={() => onRun(script.id)}
          className="flex-1 px-3 py-1 rounded bg-emerald-600 text-white text-sm hover:bg-emerald-700"
        >
          立即运行
        </button>
      </div>

      <details className="text-xs text-neutral-500">
        <summary className="cursor-pointer">步骤详情（{script.steps.length}）</summary>
        <ol className="mt-2 flex flex-col gap-1 list-decimal list-inside">
          {script.steps.map((s, i) => (
            <li key={i}>
              <code className="text-neutral-700">{s.kind}</code>
              {s.kind === 'click' && ` · ${s.selector.textContent ?? s.selector.css.slice(0, 40)}`}
              {s.kind === 'input' && ` · ${s.selector.css.slice(0, 40)} = "${s.value.slice(0, 20)}"`}
            </li>
          ))}
        </ol>
      </details>

      {script.apiParams && script.apiParams.length > 0 && (
        <details open className="text-xs text-neutral-500">
          <summary className="cursor-pointer">
            可调参数（{script.apiParams.length}）
            <span className="ml-2 text-emerald-600">AI 可传入</span>
          </summary>
          <div className="mt-2 flex flex-col gap-1">
            {script.apiParams.map((p, i) => (
              <ApiParamRow key={i} param={p} />
            ))}
          </div>
        </details>
      )}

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
            <RunHistoryRow key={i} run={r} />
          ))}
        </ul>
      </details>

      <button
        onClick={() => {
          if (confirm(`删除脚本「${script.name}」？`)) onDelete(script.id);
        }}
        className="text-xs text-red-600 hover:underline self-start"
      >
        删除脚本
      </button>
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

function RunHistoryRow({ run }: { run: RunResult }) {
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
    </li>
  );
}

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

function DiagnosisCard({ script }: { script: Script }) {
  const d = diagnoseScript(script);
  const cls =
    d.level === 'success' ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
      : d.level === 'warning' ? 'bg-amber-50 border-amber-300 text-amber-900'
        : 'bg-red-50 border-red-300 text-red-900';
  return (
    <div className={`border rounded p-3 flex flex-col gap-1 ${cls}`}>
      <div className="font-medium text-sm">{d.title}</div>
      {d.bullets.length > 0 && (
        <ul className="text-xs flex flex-col gap-1 mt-1">
          {d.bullets.map((b, i) => <li key={i}>{b}</li>)}
        </ul>
      )}
    </div>
  );
}

function ApiParamRow({ param }: { param: ApiParam }) {
  return (
    <div className="border rounded px-2 py-1 flex items-center justify-between gap-2 text-xxs">
      <div className="flex flex-col">
        <span className="font-mono font-medium text-neutral-800">{param.name}</span>
        <span className="text-neutral-400">
          录制时 <span className="font-mono">{humanizeDateSample(param.sample, param.type)}</span>
        </span>
      </div>
      <div className="font-mono text-neutral-600 whitespace-nowrap">
        默认 {param.default}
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
