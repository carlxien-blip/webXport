// 同步队列：记录哪些脚本「本地已写但未上云」。这是防丢的关键——
// 任何写入操作先标 dirty，推送成功后再标 clean。推送失败 / 没登录 /
// 没会员 / 离线 都保持 dirty。下次 login / license 续费 / 重连网络
// 时由 cloud-sync 调用 flushQueue 把队列里的全部重推。
//
// UI 拿这个数据展示「☁ 已同步 / ⏳ 待同步 / ⚠ 同步失败」三态。

const DIRTY_KEY = 'webxport.sync.dirty.v1';

interface DirtyState {
  /** scriptId list — these were written locally and need PUT to server. */
  scriptIds: string[];
  /** Tombstones that need DELETE to server. */
  pendingDeletes: { id: string; updatedAt: number }[];
  /** Last successful push of any script — used to derive overall sync health UI. */
  lastSuccessAt: number | null;
  /** Last failed push reason (for UI debugging). */
  lastFailure: { at: number; message: string } | null;
}

async function readDirty(): Promise<DirtyState> {
  const out = await chrome.storage.local.get(DIRTY_KEY);
  const s = out[DIRTY_KEY] as Partial<DirtyState> | undefined;
  return {
    scriptIds: s?.scriptIds ?? [],
    pendingDeletes: s?.pendingDeletes ?? [],
    lastSuccessAt: s?.lastSuccessAt ?? null,
    lastFailure: s?.lastFailure ?? null,
  };
}

async function writeDirty(state: DirtyState): Promise<void> {
  await chrome.storage.local.set({ [DIRTY_KEY]: state });
}

export async function markScriptDirty(scriptId: string): Promise<void> {
  const s = await readDirty();
  if (!s.scriptIds.includes(scriptId)) {
    s.scriptIds.push(scriptId);
    await writeDirty(s);
  }
}

export async function markScriptSynced(scriptId: string): Promise<void> {
  const s = await readDirty();
  const before = s.scriptIds.length;
  s.scriptIds = s.scriptIds.filter((x) => x !== scriptId);
  s.lastSuccessAt = Date.now();
  s.lastFailure = null; // any success clears global failure state
  if (s.scriptIds.length !== before || s.lastFailure !== null) await writeDirty(s);
  else await writeDirty(s); // also save lastSuccessAt
}

export async function markDeletePending(scriptId: string, updatedAt: number): Promise<void> {
  const s = await readDirty();
  // Replace any existing pending delete for this id (keep the later updatedAt)
  s.pendingDeletes = s.pendingDeletes.filter((d) => d.id !== scriptId);
  s.pendingDeletes.push({ id: scriptId, updatedAt });
  // The script can't be dirty AND pending-delete simultaneously — if user
  // creates+deletes fast, delete wins.
  s.scriptIds = s.scriptIds.filter((x) => x !== scriptId);
  await writeDirty(s);
}

export async function markDeleteSynced(scriptId: string): Promise<void> {
  const s = await readDirty();
  s.pendingDeletes = s.pendingDeletes.filter((d) => d.id !== scriptId);
  s.lastSuccessAt = Date.now();
  await writeDirty(s);
}

export async function markFailure(message: string): Promise<void> {
  const s = await readDirty();
  s.lastFailure = { at: Date.now(), message };
  await writeDirty(s);
}

export async function getDirtyState(): Promise<DirtyState> {
  return readDirty();
}

/** 一次性迁移：把传入的所有现存脚本 ID 标 dirty。
 *  用途：用户从 v0.1.x（无云同步）/ v0.2.0（云同步但无 dirty queue）升级到 v0.2.1+ 时，
 *  本地可能有 N 个脚本根本没被推过。这一刀把它们全列入待推送队列，
 *  下次 flushQueue（SW 启动 / popup 打开）触发时全部上云。 */
const BOOTSTRAP_KEY = 'webxport.sync.bootstrap.v1';
/** 第二次一次性迁移：owner 字段是 v0.2.x 才加的，老脚本本地 / 云端都没归属。
 *  在 cloudPullSafely 拉完云之后跑，把仍然没 owner 的本地脚本盖上当前 Profile。 */
const OWNER_BOOTSTRAP_KEY = 'webxport.sync.ownerBootstrap.v1';

/** 检查 owner 迁移是否需要跑（一次性）。 */
export async function needsOwnerBootstrap(): Promise<boolean> {
  const out = await chrome.storage.local.get(OWNER_BOOTSTRAP_KEY);
  return !out[OWNER_BOOTSTRAP_KEY];
}

/** 标记 owner 迁移已完成。 */
export async function markOwnerBootstrapped(): Promise<void> {
  await chrome.storage.local.set({ [OWNER_BOOTSTRAP_KEY]: Date.now() });
}

/** 第三次一次性迁移（profile opt-in 改造）：把旧版本系统自动生成的随机 profile
 *  归属清理掉——默认 `Profile-xxxx` 归属剥成无主，用户真起过名的重新用名字当 id。 */
const PROFILE_V2_KEY = 'webxport.migration.profileV2.v1';

export async function needsProfileV2Migration(): Promise<boolean> {
  const out = await chrome.storage.local.get(PROFILE_V2_KEY);
  return !out[PROFILE_V2_KEY];
}

export async function markProfileV2Migrated(): Promise<void> {
  await chrome.storage.local.set({ [PROFILE_V2_KEY]: Date.now() });
}

export async function bootstrapDirtyIfNeeded(allScriptIds: string[]): Promise<boolean> {
  const out = await chrome.storage.local.get(BOOTSTRAP_KEY);
  if (out[BOOTSTRAP_KEY]) return false; // already bootstrapped

  if (allScriptIds.length > 0) {
    const s = await readDirty();
    const set = new Set(s.scriptIds);
    for (const id of allScriptIds) set.add(id);
    s.scriptIds = Array.from(set);
    await writeDirty(s);
    console.log(`[sync-queue] bootstrap marked ${allScriptIds.length} existing scripts as dirty`);
  }
  await chrome.storage.local.set({ [BOOTSTRAP_KEY]: Date.now() });
  return true;
}
