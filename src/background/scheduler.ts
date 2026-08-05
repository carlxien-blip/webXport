import { listScripts, getScript } from './storage';
import { runScript } from './runner';
import { getProfile } from './profile';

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
