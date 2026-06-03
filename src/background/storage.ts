import type { Script, RunResult } from '../shared/types';
import { MAX_RUN_HISTORY } from '../shared/types';
import { pushScript, pushDelete } from './cloud-sync';
import { getProfile } from './profile';

const KEY = 'webxport.scripts.v1';

interface Stored {
  scripts: Script[];
}

interface LegacyScript extends Omit<Script, 'runs'> {
  runs?: RunResult[];
  lastRun?: RunResult;
}

async function readAll(): Promise<Stored> {
  const out = await chrome.storage.local.get(KEY);
  const data = (out[KEY] as { scripts: LegacyScript[] } | undefined) ?? { scripts: [] };
  for (const s of data.scripts) {
    if (!Array.isArray(s.runs)) {
      s.runs = s.lastRun ? [s.lastRun] : [];
    }
    delete s.lastRun;
  }
  return data as Stored;
}

async function writeAll(data: Stored): Promise<void> {
  await chrome.storage.local.set({ [KEY]: data });
}

export async function listScripts(): Promise<Script[]> {
  const { scripts } = await readAll();
  return scripts.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getScript(id: string): Promise<Script | null> {
  const { scripts } = await readAll();
  return scripts.find((s) => s.id === id) ?? null;
}

export async function upsertScript(script: Script): Promise<void> {
  // Local-originated write: stamp updatedAt so cloud sync gets a fresh LWW marker.
  // Owner Profile handling（profile 改成 opt-in 后）：
  //   - 没起店名（profile.id 为空）→ 完全不盖 owner，脚本保持无主、所有 Chrome 可见
  //   - 起了店名 → 只给本来无主 / 本店的脚本盖；别店录的脚本不抢
  const profile = await getProfile();
  const named = profile.id !== '';
  const isOwn = !script.ownerProfileId || script.ownerProfileId === profile.id;
  const next: Script = {
    ...script,
    updatedAt: Date.now(),
    ownerProfileId: named ? (script.ownerProfileId ?? profile.id) : script.ownerProfileId,
    ownerProfileLabel: named && isOwn ? profile.label : script.ownerProfileLabel,
  };
  await writeSingle(next);
  void pushScript(next);
}

/** profile opt-in 改造的一次性迁移：清理旧版本系统自动生成的随机 profile 归属。
 *   - 默认 `Profile-xxxx` 归属（用户从没起过名）→ 剥成无主 → MCP 立刻全可见
 *   - 用户真起过名的（label 不是默认格式）→ 把 id 改成 label 本身（label-as-id）
 *  改过的脚本推回云端，清掉同账号其他设备上的脏归属。返回改动条数。 */
export async function migrateOwnersV2(): Promise<number> {
  const { scripts } = await readAll();
  const touched: Script[] = [];
  for (const s of scripts) {
    if (!s.ownerProfileId) continue;
    const looksAuto =
      !s.ownerProfileLabel || s.ownerProfileLabel === `Profile-${s.ownerProfileId.slice(0, 4)}`;
    if (looksAuto) {
      delete s.ownerProfileId;
      delete s.ownerProfileLabel;
    } else if (s.ownerProfileId !== s.ownerProfileLabel) {
      s.ownerProfileId = s.ownerProfileLabel;
    } else {
      continue;
    }
    s.updatedAt = Date.now();
    touched.push(s);
  }
  if (touched.length) {
    await writeAll({ scripts });
    for (const s of touched) void pushScript(s);
  }
  return touched.length;
}

/** 用户给 Chrome 起名 / 改名 / 取消名时调用。把「原本属于我的」脚本（无主 或
 *  旧店名）重新盖成新店名——单店转多店时声明「这台 Chrome 上录的都归这家店」。
 *  newLabel 为空 = 取消命名，把它们剥回无主。改动推回云。 */
export async function restampOwnership(oldId: string, newLabel: string): Promise<void> {
  const { scripts } = await readAll();
  const touched: Script[] = [];
  for (const s of scripts) {
    const wasMine = !s.ownerProfileId || s.ownerProfileId === oldId;
    if (!wasMine) continue;
    if (newLabel) {
      if (s.ownerProfileId === newLabel) continue;
      s.ownerProfileId = newLabel;
      s.ownerProfileLabel = newLabel;
    } else {
      if (!s.ownerProfileId) continue;
      delete s.ownerProfileId;
      delete s.ownerProfileLabel;
    }
    s.updatedAt = Date.now();
    touched.push(s);
  }
  if (touched.length) {
    await writeAll({ scripts });
    for (const s of touched) void pushScript(s);
  }
}

/** Local upsert WITHOUT touching updatedAt and WITHOUT cloud push. Used by
 *  cloud-sync's pull path — the incoming Script already carries the cloud's
 *  authoritative updatedAt, and we'd loop forever if we pushed it back. */
export async function upsertScriptSilent(script: Script): Promise<void> {
  await writeSingle(script);
}

async function writeSingle(script: Script): Promise<void> {
  const data = await readAll();
  const idx = data.scripts.findIndex((s) => s.id === script.id);
  if (idx >= 0) data.scripts[idx] = script;
  else data.scripts.push(script);
  await writeAll(data);
}

export async function patchScript(id: string, patch: Partial<Script>): Promise<Script | null> {
  const data = await readAll();
  const s = data.scripts.find((s) => s.id === id);
  if (!s) return null;
  Object.assign(s, patch, { updatedAt: Date.now() });
  await writeAll(data);
  return s;
}

export async function deleteScript(id: string): Promise<void> {
  await deleteScriptSilent(id);
  void pushDelete(id);
}

/** Local delete without cloud push. Used by cloud-sync's pull when remote
 *  already has a tombstone for this id. */
export async function deleteScriptSilent(id: string): Promise<void> {
  const data = await readAll();
  data.scripts = data.scripts.filter((s) => s.id !== id);
  await writeAll(data);
}

export async function recordRunResult(scriptId: string, result: RunResult): Promise<void> {
  const data = await readAll();
  const s = data.scripts.find((s) => s.id === scriptId);
  if (!s) return;
  s.runs = [result, ...s.runs].slice(0, MAX_RUN_HISTORY);
  s.updatedAt = Date.now();
  await writeAll(data);
}
