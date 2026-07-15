/** 「浏览器一个窗口都没有」时也能创建后台 tab。
 *
 * 生产报错「No current window」（arkad.xiaohongshu.com / sycm.taobao.com，2026-07 近 14 天
 * 十余条）：定时重放由 alarm 在 service worker 里触发，而用户把 Chrome 窗口全关了
 * （Chrome 本体还活着——mac 常态 / Windows 后台模式）。`chrome.tabs.create` 找不到
 * 「当前窗口」可挂 → 直接抛「No current window」，整次导出全军覆没。
 *
 * 兜底：只在命中这个特定错误时 `chrome.windows.create` 新开一个**最小化**窗口再跑
 * （不抢焦点、不闪屏——保守实现，半夜定时任务不该突然弹一个全尺寸窗口）。
 * 其余错误原样抛，不吞。
 */
/** 兜底开出的窗口 id。run 收尾时据此清理，不留幽灵窗（isRunning 保证同时只有一次 run，
 *  单变量够用）。 */
let createdWindowId: number | null = null;

export async function createBackgroundTab(url: string): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.create({ url, active: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no current window/i.test(msg)) throw e;
    // 注意：state:'minimized' 不能与 focused 同传（Chrome API 限制），只传 state。
    const win = await chrome.windows.create({ url, state: 'minimized' });
    // 先记 id 再验 tab——就算下面抛错，这个空窗也能被收尾清理掉
    if (win?.id != null) createdWindowId = win.id;
    const tab = win?.tabs?.[0];
    if (!tab) throw new Error('No current window：已新开最小化窗口兜底，但没拿到 tab');
    return tab;
  }
}

/** run 收尾时调：兜底窗口若还在、且里面**只剩本次 run 的 tab**（或已空）→ 关掉，
 *  不留幽灵最小化窗。窗口里已有用户自己开的别的 tab / 单个 tab 但对不上本次 run 的
 *  tabId → 一律不动（宁留勿误杀用户窗口）。无论关没关，本模块都不再跟踪它。 */
export async function closeBackgroundWindowIfOwned(runTabId: number | null): Promise<void> {
  const winId = createdWindowId;
  if (winId == null) return;
  createdWindowId = null; // 一次性：留下的窗口归用户，下次 run 不再碰
  try {
    const win = await chrome.windows.get(winId, { populate: true });
    const tabs = win.tabs ?? [];
    const onlyOurs =
      tabs.length === 0 || (tabs.length === 1 && runTabId != null && tabs[0].id === runTabId);
    if (onlyOurs) await chrome.windows.remove(winId);
  } catch {
    /* 窗口已经没了（用户手动关了/浏览器退出），正好 */
  }
}
