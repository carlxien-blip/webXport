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
export async function createBackgroundTab(url: string): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.create({ url, active: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no current window/i.test(msg)) throw e;
    // 注意：state:'minimized' 不能与 focused 同传（Chrome API 限制），只传 state。
    const win = await chrome.windows.create({ url, state: 'minimized' });
    const tab = win?.tabs?.[0];
    if (!tab) throw new Error('No current window：已新开最小化窗口兜底，但没拿到 tab');
    return tab;
  }
}
