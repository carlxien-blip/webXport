import { listScripts, getScript, recordRunResult } from './storage';
import { runScript } from './runner';
import { getProfile } from './profile';
import { checkScheduledRun } from './license';
import type { RunResult } from '../shared/types';

const PREFIX = 'webxport:';

export function initScheduler(): void {
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (!alarm.name.startsWith(PREFIX)) return;
    const id = alarm.name.slice(PREFIX.length);
    const script = await getScript(id);
    if (!script) {
      chrome.alarms.clear(alarm.name);
      return;
    }
    // 跨 Profile 保护：脚本是别的 Profile 录的就不要在这边触发——cookie 不同
    // 大概率拉错店或失败。云同步会把别处录的脚本拖到这边，所以这条 alarm
    // 可能根本不该是我们的事。
    // 只有当前 Chrome 起了店名才做隔离；没起名 = 单店，跑自己有的一切（和 MCP
    // 「未命名连接不过滤」保持一致）。
    const profile = await getProfile();
    if (profile.id && script.ownerProfileId && script.ownerProfileId !== profile.id) {
      console.log('[scheduler] skip cross-profile alarm', id, 'owner=', script.ownerProfileLabel);
      chrome.alarms.clear(alarm.name);
      return;
    }
    // 付费墙第三扇门（2026-08-06 补）：popup 到期后整个 UI 换成锁屏、MCP 在
    // mcp-bridge 的 dispatch 拦，只有定时这扇门一直没锁——生产库里真有试用到期的
    // 用户还在天天跑存量脚本。判定直接复用 license.ts，它自带的宽容一条都没绕：
    // 服务器不可达 / 5xx / 429 会用旧缓存放行 7 天，我们的机器抖一下不该停掉
    // 付费用户的定时导出。
    const gate = await checkScheduledRun();
    if (!gate.ok) {
      console.warn('[scheduler] license 没过，跳过本次定时运行:', script.name, gate.message);
      // 静默不跑比不锁更糟（用户只会觉得「定时任务莫名其妙坏了」）——写进运行历史，
      // 跟所有别的失败走同一条通道：popup 的「上次失败」+ MCP get_runs。
      // 同一条理由不重复占位：历史只留 10 条，天天记一模一样的会把真正的
      // 成功/失败记录挤没。
      const at = Date.now();
      const last = script.runs?.[0]; // 老脚本可能没有 runs 字段，别在这儿抛

      if (!(last && last.status === 'failed' && last.error === gate.message)) {
        const blocked: RunResult = {
          startedAt: at,
          endedAt: at,
          status: 'failed',
          error: gate.message,
          downloadedFiles: [],
        };
        await recordRunResult(script.id, blocked);
      }
      // alarm 不清：用户买断/登录回来之后第二天自己就恢复了，不用他重设定时。
      return;
    }
    // 同刻到期的多个 alarm 会被 SW 唤醒后一起放出来。runScript 内部已排队（撞上就等，
    // 前一个跑完自动接着跑），并且把「队列满 / 等待超时」这两种撞车也写进运行历史 +
    // 上报服务器 —— 所以这里再也没有「撞锁 → 静默丢一次任务」那条路。
    try {
      const result = await runScript(script);
      if (result.status !== 'success') {
        console.warn('[scheduler] 定时运行未成功:', script.name, result.status, result.error ?? '');
      }
    } catch (e) {
      // runScript 正常不抛（错误都转成 RunResult），走到这儿说明是收尾阶段的意外错误。
      console.error('[scheduler] 定时运行抛出未预期错误:', script.name, e);
    }
  });
}

export async function syncAllAlarms(): Promise<void> {
  const all = await chrome.alarms.getAll();
  for (const a of all) {
    if (a.name.startsWith(PREFIX)) chrome.alarms.clear(a.name);
  }
  const profile = await getProfile();
  const scripts = await listScripts();
  for (const s of scripts) {
    if (!s.schedule.timeOfDay) continue;
    // 起了店名才隔离；没起名就为所有脚本注册 alarm。
    if (profile.id && s.ownerProfileId && s.ownerProfileId !== profile.id) continue;
    await scheduleScript(s.id, s.schedule.timeOfDay);
  }
}

export async function scheduleScript(scriptId: string, timeOfDay: string): Promise<void> {
  const [hh, mm] = timeOfDay.split(':').map(Number);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return;

  const next = new Date();
  next.setHours(hh, mm, 0, 0);
  if (next.getTime() <= Date.now()) {
    next.setDate(next.getDate() + 1);
  }
  await chrome.alarms.create(PREFIX + scriptId, {
    when: next.getTime(),
    periodInMinutes: 24 * 60,
  });
}

export async function unscheduleScript(scriptId: string): Promise<void> {
  await chrome.alarms.clear(PREFIX + scriptId);
}
