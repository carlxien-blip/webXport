// 「No current window」兜底（2026-07 生产报错：arkad.xiaohongshu.com / sycm.taobao.com）：
// 定时重放触发时用户把 Chrome 窗口全关了（Chrome 本体还活着），chrome.tabs.create 抛
// "No current window" → 整次导出失败。兜底 = 只在命中该错误时新开一个**最小化**窗口再跑。
// 收尾：run 结束若兜底窗口只剩本次 run 的 tab（或已空）→ 关掉，不留幽灵窗；
// 里面有用户自己的 tab 就不动（宁留勿误杀）。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createBackgroundTab, closeBackgroundWindowIfOwned } from '../src/background/background-tab';

interface ChromeStub {
  tabsCreate?: unknown;
  windowsCreate?: unknown;
  windowsGet?: unknown;
  windowsRemove?: unknown;
}

function stubChrome(o: ChromeStub) {
  const stub = {
    tabs: { create: o.tabsCreate ?? vi.fn() },
    windows: {
      create: o.windowsCreate ?? vi.fn(),
      get: o.windowsGet ?? vi.fn(),
      remove: o.windowsRemove ?? vi.fn(),
    },
  };
  vi.stubGlobal('chrome', stub);
  return stub;
}

/** 走一遍兜底路径，让模块记住 createdWindowId=winId、返回 tab。 */
async function createViaFallback(winId: number, tabId: number) {
  const tab = { id: tabId };
  stubChrome({
    tabsCreate: vi.fn().mockRejectedValue(new Error('No current window')),
    windowsCreate: vi.fn().mockResolvedValue({ id: winId, tabs: [tab] }),
  });
  return createBackgroundTab('https://sycm.taobao.com/');
}

afterEach(async () => {
  // 清模块状态：windows.get 直接抛 → 走 catch，createdWindowId 归零，不跨测试串
  stubChrome({ windowsGet: vi.fn().mockRejectedValue(new Error('gone')) });
  await closeBackgroundWindowIfOwned(null);
  vi.unstubAllGlobals();
});

describe('createBackgroundTab', () => {
  it('正常路径：直接 tabs.create({active:false})，不碰 windows', async () => {
    const tab = { id: 42 };
    const tabsCreate = vi.fn().mockResolvedValue(tab);
    const stub = stubChrome({ tabsCreate });

    await expect(createBackgroundTab('https://sycm.taobao.com/')).resolves.toBe(tab);
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://sycm.taobao.com/', active: false });
    expect(stub.windows.create).not.toHaveBeenCalled();
  });

  it('No current window → windows.create 最小化窗口兜底，返回窗口里的 tab', async () => {
    const tab = await createViaFallback(99, 7);
    expect(tab).toEqual({ id: 7 });
    expect(globalThis.chrome.windows.create as ReturnType<typeof vi.fn>)
      .toHaveBeenCalledWith({ url: 'https://sycm.taobao.com/', state: 'minimized' });
  });

  it('其它错误原样抛，不开窗（不吞真错误）', async () => {
    const stub = stubChrome({
      tabsCreate: vi.fn().mockRejectedValue(new Error('Tabs cannot be edited right now')),
    });
    await expect(createBackgroundTab('https://x.com/')).rejects.toThrow('Tabs cannot be edited right now');
    expect(stub.windows.create).not.toHaveBeenCalled();
  });

  it('兜底开窗却没拿到 tab → 抛带上下文的错（窗口 id 仍被记住，可被收尾清理）', async () => {
    stubChrome({
      tabsCreate: vi.fn().mockRejectedValue(new Error('No current window')),
      windowsCreate: vi.fn().mockResolvedValue({ id: 55, tabs: [] }),
    });
    await expect(createBackgroundTab('https://x.com/')).rejects.toThrow('最小化窗口');

    // 空窗也能被收尾关掉，不留幽灵
    const windowsRemove = vi.fn().mockResolvedValue(undefined);
    stubChrome({
      windowsGet: vi.fn().mockResolvedValue({ id: 55, tabs: [] }),
      windowsRemove,
    });
    await closeBackgroundWindowIfOwned(null);
    expect(windowsRemove).toHaveBeenCalledWith(55);
  });
});

describe('closeBackgroundWindowIfOwned — run 收尾清理幽灵窗', () => {
  it('没开过兜底窗 → 什么都不查不关', async () => {
    const stub = stubChrome({});
    await closeBackgroundWindowIfOwned(7);
    expect(stub.windows.get).not.toHaveBeenCalled();
    expect(stub.windows.remove).not.toHaveBeenCalled();
  });

  it('兜底窗里只剩本次 run 的 tab → 关窗', async () => {
    await createViaFallback(99, 7);
    const windowsRemove = vi.fn().mockResolvedValue(undefined);
    stubChrome({
      windowsGet: vi.fn().mockResolvedValue({ id: 99, tabs: [{ id: 7 }] }),
      windowsRemove,
    });
    await closeBackgroundWindowIfOwned(7);
    expect(windowsRemove).toHaveBeenCalledWith(99);
  });

  it('窗里有用户自己开的别的 tab → 不动（宁留勿误杀）', async () => {
    await createViaFallback(99, 7);
    const windowsRemove = vi.fn();
    stubChrome({
      windowsGet: vi.fn().mockResolvedValue({ id: 99, tabs: [{ id: 7 }, { id: 9 }] }),
      windowsRemove,
    });
    await closeBackgroundWindowIfOwned(7);
    expect(windowsRemove).not.toHaveBeenCalled();
  });

  it('单个 tab 但对不上本次 run 的 tabId（或 tabId 未知）→ 不关', async () => {
    await createViaFallback(99, 7);
    const windowsRemove = vi.fn();
    stubChrome({
      windowsGet: vi.fn().mockResolvedValue({ id: 99, tabs: [{ id: 8 }] }),
      windowsRemove,
    });
    await closeBackgroundWindowIfOwned(null);
    expect(windowsRemove).not.toHaveBeenCalled();
  });

  it('窗口已经没了（用户手关/浏览器退出）→ 静默，不抛', async () => {
    await createViaFallback(99, 7);
    stubChrome({ windowsGet: vi.fn().mockRejectedValue(new Error('No window with id: 99')) });
    await expect(closeBackgroundWindowIfOwned(7)).resolves.toBeUndefined();
  });

  it('一次性：处理过一次后不再跟踪（留下的窗口归用户）', async () => {
    await createViaFallback(99, 7);
    const windowsGet = vi.fn().mockResolvedValue({ id: 99, tabs: [{ id: 7 }, { id: 9 }] });
    stubChrome({ windowsGet });
    await closeBackgroundWindowIfOwned(7); // 有用户 tab，不关，但停止跟踪
    await closeBackgroundWindowIfOwned(7);
    expect(windowsGet).toHaveBeenCalledTimes(1);
  });
});
