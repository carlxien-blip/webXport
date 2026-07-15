// 「No current window」兜底（2026-07 生产报错：arkad.xiaohongshu.com / sycm.taobao.com）：
// 定时重放触发时用户把 Chrome 窗口全关了（Chrome 本体还活着），chrome.tabs.create 抛
// "No current window" → 整次导出失败。兜底 = 只在命中该错误时新开一个**最小化**窗口再跑。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createBackgroundTab } from '../src/background/background-tab';

function stubChrome(overrides: { tabsCreate?: unknown; windowsCreate?: unknown }) {
  vi.stubGlobal('chrome', {
    tabs: { create: overrides.tabsCreate ?? vi.fn() },
    windows: { create: overrides.windowsCreate ?? vi.fn() },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('createBackgroundTab', () => {
  it('正常路径：直接 tabs.create({active:false})，不碰 windows', async () => {
    const tab = { id: 42 };
    const tabsCreate = vi.fn().mockResolvedValue(tab);
    const windowsCreate = vi.fn();
    stubChrome({ tabsCreate, windowsCreate });

    await expect(createBackgroundTab('https://sycm.taobao.com/')).resolves.toBe(tab);
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://sycm.taobao.com/', active: false });
    expect(windowsCreate).not.toHaveBeenCalled();
  });

  it('No current window → windows.create 最小化窗口兜底，返回窗口里的 tab', async () => {
    const tab = { id: 7 };
    const tabsCreate = vi.fn().mockRejectedValue(new Error('No current window'));
    const windowsCreate = vi.fn().mockResolvedValue({ tabs: [tab] });
    stubChrome({ tabsCreate, windowsCreate });

    await expect(createBackgroundTab('https://arkad.xiaohongshu.com/')).resolves.toBe(tab);
    expect(windowsCreate).toHaveBeenCalledWith({ url: 'https://arkad.xiaohongshu.com/', state: 'minimized' });
  });

  it('其它错误原样抛，不开窗（不吞真错误）', async () => {
    const tabsCreate = vi.fn().mockRejectedValue(new Error('Tabs cannot be edited right now'));
    const windowsCreate = vi.fn();
    stubChrome({ tabsCreate, windowsCreate });

    await expect(createBackgroundTab('https://x.com/')).rejects.toThrow('Tabs cannot be edited right now');
    expect(windowsCreate).not.toHaveBeenCalled();
  });

  it('兜底开窗却没拿到 tab → 抛带上下文的错', async () => {
    const tabsCreate = vi.fn().mockRejectedValue(new Error('No current window'));
    const windowsCreate = vi.fn().mockResolvedValue({ tabs: [] });
    stubChrome({ tabsCreate, windowsCreate });

    await expect(createBackgroundTab('https://x.com/')).rejects.toThrow('最小化窗口');
  });
});
