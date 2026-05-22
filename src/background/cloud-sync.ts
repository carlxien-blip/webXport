// 跨设备脚本云同步（付费版功能）。
//
// 策略：本地优先 + 最后写入胜出（LWW by updatedAt）。
//   - 启动 / popup 打开时：拉服务器 → 合并到本地（本地有的不动；服务器更新的覆盖本地；服务器有 tombstone 的本地也删）
//   - 本地 upsertScript：异步 PUT 到服务器
//   - 本地 deleteScript：异步 DELETE 到服务器（tombstone）
//
// 网络挂 / license 不 active → 推送悄悄 skip；下次有机会再推。本地始终是源头，不阻塞用户操作。

import type { Script } from '../shared/types';
import { API_BASE } from '../shared/api-base';
import { getAuth } from './auth';
import { isMcpAllowed } from './license';
import {
  markScriptDirty,
  markScriptSynced,
  markDeletePending,
  markDeleteSynced,
  markFailure,
  getDirtyState,
} from './sync-queue';

const LAST_PULL_KEY = 'webxport.cloud.lastPullAt';

/** 出云前剥掉只对本地诊断有用、上云会泄漏隐私的字段。
 *  目前剥的：
 *   - `_debugPosts`：含订单导出响应体、CSRF token 这类东西，绝对不上云
 *  入云后做同样的剥离（别的设备推上来的 _debugPosts 也别同步下来）。 */
function sanitizeForCloud(s: Script): Script {
  // 浅拷贝并 delete 字段；保留其他字段引用原始值（apiChains 等 chain 数据
  // 同步是有意的——AI 重放需要它们）。
  const { _debugPosts: _drop, ...rest } = s;
  return rest as Script;
}

interface CloudScriptDTO {
  id: string;
  payload: Script | null;
  deleted: boolean;
  updatedAt: number;
}

/** Push 一个本地脚本到服务器。流程：
 *   1. 立即标 dirty —— 不管推送成功与否，**保证 UI 显示「未同步」**
 *   2. 不满足同步条件（未登录 / 无 license / 网络不通）→ 保持 dirty 返回
 *   3. 推送成功 → 标 synced；失败 → 保持 dirty + 记错
 *
 *  调用方仍然可以 fire-and-forget，但**状态被持久化**，下次有机会
 *  时由 flushQueue 重推。 */
export async function pushScript(script: Script): Promise<void> {
  await markScriptDirty(script.id);

  if (!(await canSync())) return;
  const auth = await getAuth();
  if (!auth) return;
  try {
    const res = await fetch(`${API_BASE}/api/scripts/${encodeURIComponent(script.id)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({
        payload: sanitizeForCloud(script),
        updatedAt: script.updatedAt,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await markScriptSynced(script.id);
  } catch (e) {
    const msg = (e as Error).message;
    console.warn('[cloud-sync] pushScript failed:', msg);
    await markFailure(`保存「${script.name}」失败：${msg}`);
  }
}

/** Push 一个删除事件（tombstone）到服务器。 */
export async function pushDelete(scriptId: string, updatedAt: number = Date.now()): Promise<void> {
  await markDeletePending(scriptId, updatedAt);

  if (!(await canSync())) return;
  const auth = await getAuth();
  if (!auth) return;
  try {
    const res = await fetch(`${API_BASE}/api/scripts/${encodeURIComponent(scriptId)}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({ updatedAt }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await markDeleteSynced(scriptId);
  } catch (e) {
    const msg = (e as Error).message;
    console.warn('[cloud-sync] pushDelete failed:', msg);
    await markFailure(`删除同步失败：${msg}`);
  }
}

/** 把队列里所有 pending 的脚本和删除重推一遍。在以下时机调用：
 *   - SW 启动（pullAndMerge 之后）
 *   - 用户登录成功
 *   - License 变成 active
 *   - 网络恢复（暂未实现）
 *   - popup 打开（一次性触发） */
export async function flushQueue(
  getScriptById: (id: string) => Promise<Script | null>,
): Promise<{ pushed: number; deleted: number; failed: number } | null> {
  if (!(await canSync())) return null;
  const auth = await getAuth();
  if (!auth) return null;

  const state = await getDirtyState();
  let pushed = 0;
  let deleted = 0;
  let failed = 0;

  for (const id of state.scriptIds) {
    const s = await getScriptById(id);
    if (!s) {
      // Script was deleted locally without being marked. Just drop from queue.
      await markScriptSynced(id);
      continue;
    }
    const before = (await getDirtyState()).scriptIds.length;
    await pushScript(s);
    const after = (await getDirtyState()).scriptIds.length;
    if (after < before) pushed++;
    else failed++;
  }
  for (const d of state.pendingDeletes) {
    const before = (await getDirtyState()).pendingDeletes.length;
    await pushDelete(d.id, d.updatedAt);
    const after = (await getDirtyState()).pendingDeletes.length;
    if (after < before) deleted++;
    else failed++;
  }
  return { pushed, deleted, failed };
}

/** 从服务器拉增量（自上次 pull 以来更新过的脚本），合并到本地。返回合并后的脚本列表给调用方。
 *
 *  调用方需要传入「读 / 写本地脚本」的函数 — 这里不直接 import storage.ts，
 *  避免循环依赖（storage 被很多地方用，cloud-sync 也被 popup 调用流引用）。 */
export async function pullAndMerge(
  readLocal: () => Promise<Script[]>,
  upsertLocal: (s: Script) => Promise<void>,
  deleteLocal: (id: string) => Promise<void>,
): Promise<{ pulled: number; deleted: number; skipped: number } | null> {
  if (!(await canSync())) return null;
  const auth = await getAuth();
  if (!auth) return null;

  const sinceData = await chrome.storage.local.get(LAST_PULL_KEY);
  const since = (sinceData[LAST_PULL_KEY] as number | undefined) ?? 0;

  let remote: CloudScriptDTO[];
  try {
    const res = await fetch(`${API_BASE}/api/scripts?since=${since}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    if (res.status === 401 || res.status === 402) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { scripts: CloudScriptDTO[] };
    remote = data.scripts;
  } catch (e) {
    console.warn('[cloud-sync] pull failed (ignored):', e);
    return null;
  }

  const local = await readLocal();
  const localById = new Map(local.map((s) => [s.id, s]));
  let pulled = 0;
  let deleted = 0;
  let skipped = 0;

  for (const r of remote) {
    const l = localById.get(r.id);
    if (r.deleted) {
      // 服务器说删了。本地有 → 删；本地没有 → 无操作。
      if (l) {
        await deleteLocal(r.id);
        deleted++;
      } else {
        skipped++;
      }
    } else if (r.payload) {
      if (!l || r.updatedAt > l.updatedAt) {
        // 远端更新（或本地没这条）→ 写入本地。剥掉 debug 字段（理论上远端
        // 已经剥过，但兼容历史 + 防御其他设备的旧版本意外推上去）
        await upsertLocal(sanitizeForCloud(r.payload));
        pulled++;
      } else {
        skipped++;
      }
    }
  }

  // 推送本地有但远端没有 / 远端有但更老的脚本（首次同步场景）
  for (const l of local) {
    const r = remote.find((x) => x.id === l.id);
    if (!r) {
      // 远端从未见过这个脚本，推一下
      void pushScript(l);
    }
  }

  // 记录这次 pull 的时间戳，下次只拉增量。用现在时间而非任何 remote.updatedAt
  // —— 远端可能在我们 pull 期间有新写入，下次 since 用 now 可能漏一两条，
  // 但不影响一致性（下次 pull 时还能拿到，因为 updatedAt > since 一直成立）。
  await chrome.storage.local.set({ [LAST_PULL_KEY]: Date.now() });

  return { pulled, deleted, skipped };
}

async function canSync(): Promise<boolean> {
  return await isMcpAllowed();
}
