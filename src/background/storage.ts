import type { Script, RunResult } from '../shared/types';
import { MAX_RUN_HISTORY } from '../shared/types';
import { pushScript, pushDelete } from './cloud-sync';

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
  const next = { ...script, updatedAt: Date.now() };
  await writeSingle(next);
  void pushScript(next);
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
