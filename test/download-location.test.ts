// 下载落点可配置 + 真实绝对路径回传（2026-08-09）。
//
// 两件事一体：
//   ① 下载子目录可配置：chrome.downloads 的硬边界是 filename 只能是浏览器
//      「下载内容位置」内的相对路径（绝对路径 / `..` 越界一律非法），所以配置项
//      只能是子目录。sanitizeDownloadRoot 负责把用户输入清洗进这个边界，
//      **空输入必须回默认 'webxport'（= 不配置行为零变化）**。
//   ② AI 拿真实落点：mcp-server 老逻辑拿 ~/Downloads + 相对路径**猜**绝对路径，
//      用户改过 Chrome 下载位置 / 扩展子目录就猜错。runner 现在在 run 收尾按
//      download id 从 chrome.downloads 查回真实绝对路径（downloadedPaths），
//      mcp-server 有它就用它。
//
// runner.ts / tools.ts 是跑不进 node 的模块，照 frozen-url.test.ts /
// click-path-guards.test.ts 的先例扫源码锁结构。

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// sanitizeDownloadRoot 是纯函数（0.3.55 起搬进 shared/download-root.ts，
// 落盘和 popup 展示共用一份，显示≠实际的坑就堵死了），直接 import。
import { sanitizeDownloadRoot } from '../src/shared/download-root';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '..', 'src');

// ── ① sanitizeDownloadRoot：默认零变化 + 出不了下载目录 ─────────────────

describe('sanitizeDownloadRoot：不配置 = 行为零变化', () => {
  it.each([
    ['', 'webxport'],
    [undefined, 'webxport'],
    ['   ', 'webxport'],
    ['webxport', 'webxport'],
  ])('%j → %s', (input, expected) => {
    expect(sanitizeDownloadRoot(input as string | undefined)).toBe(expected);
  });
});

describe('sanitizeDownloadRoot：正常配置原样通过', () => {
  it.each([
    ['数据导出', '数据导出'],
    ['exports/店1', 'exports/店1'],
    ['a/b/c', 'a/b/c'],
    ['my exports', 'my exports'],
  ])('%s → %s', (input, expected) => {
    expect(sanitizeDownloadRoot(input)).toBe(expected);
  });

  it('Windows 反斜杠当分隔符', () => {
    expect(sanitizeDownloadRoot('数据\\店1')).toBe('数据/店1');
  });
});

describe('sanitizeDownloadRoot：越不出下载目录（chrome.downloads 的硬边界）', () => {
  it('`..` 段全部丢弃，纯 `..` 回默认', () => {
    expect(sanitizeDownloadRoot('..')).toBe('webxport');
    expect(sanitizeDownloadRoot('../../etc')).toBe('etc');
    expect(sanitizeDownloadRoot('a/../b')).toBe('a/b');
  });

  it('绝对路径写法降级成相对（丢开头空段）', () => {
    expect(sanitizeDownloadRoot('/abs/path')).toBe('abs/path');
  });

  it('盘符冒号等非法字符换成下划线', () => {
    expect(sanitizeDownloadRoot('C:\\data')).toBe('C_/data');
    expect(sanitizeDownloadRoot('a<b>|c')).toBe('a_b__c');
  });

  it('`.` 段与空段丢弃', () => {
    expect(sanitizeDownloadRoot('./a//b/')).toBe('a/b');
  });
});

// ── ② 结构锁：配置真的接进了 onDeterminingFilename ──────────────────────

describe('downloads.ts 结构：下载路径用配置值，不再写死 webxport', () => {
  const DL = readFileSync(join(SRC, 'background', 'downloads.ts'), 'utf8');
  const code = DL.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  it('filename 模板用 downloadRootCache（可配置），不是常量根目录', () => {
    expect(code).toContain('${downloadRootCache}/${sub}/${newBase}');
    expect(code).not.toContain("`webxport/");
  });

  it('settings 变更会刷新缓存（storage.onChanged 挂在 initDownloads 里）', () => {
    expect(code).toContain('chrome.storage.onChanged.addListener');
    expect(code).toContain('refreshDownloadRoot');
  });

  it('缓存默认值 = webxport（SW 刚醒、settings 还没读回来时也不跑偏）', () => {
    const shared = readFileSync(join(SRC, 'shared', 'download-root.ts'), 'utf8');
    expect(shared).toMatch(/DEFAULT_ROOT_FOLDER = 'webxport'/);
    expect(code).toMatch(/downloadRootCache = DEFAULT_ROOT_FOLDER/);
  });

  it('popup 详情页展示走同一份 sanitize（显示 ≠ 实际落点的坑不许回来）', () => {
    const app = readFileSync(join(SRC, 'popup', 'App.tsx'), 'utf8');
    expect(app).toMatch(/downloadRoot=\{sanitizeDownloadRoot\(settings\?\.downloadRoot\)\}/);
  });
});

// ── ③ 结构锁：真实绝对路径回传链路 ──────────────────────────────────────

describe('runner.ts 结构：run 收尾把 chrome.downloads 查回的绝对路径盖进结果', () => {
  const RUNNER = readFileSync(join(SRC, 'background', 'runner.ts'), 'utf8');
  const code = RUNNER.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  it('stampDownloadedPaths 存在且真查 chrome.downloads.search', () => {
    const fn = code.slice(code.indexOf('async function stampDownloadedPaths'));
    expect(fn).toContain('chrome.downloads.search({ id })');
    expect(fn).toContain('downloadedPaths');
  });

  it('六个结果落库口全部盖过（jzt / api 成功 / 京东下载中心 / api 失败汇合 / click / 兜底 catch）', () => {
    const uses = (code.match(/await stampDownloadedPaths\(/g) ?? []).length;
    expect(uses).toBeGreaterThanOrEqual(6);
  });

  it('getRunState 没在跑时捎带 lastRun（downloadedPaths 在里面）', () => {
    const fn = code.slice(code.indexOf('export function getRunState'), code.indexOf('export async function abortRun'));
    expect(fn).toContain('lastRun');
    expect(fn).toContain('downloadedPaths');
  });
});

describe('mcp-server tools.ts 结构：真实路径优先，猜测只做兜底', () => {
  const TOOLS = readFileSync(join(__dirname, '..', 'mcp-server', 'src', 'tools.ts'), 'utf8');
  const code = TOOLS.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  it('absoluteFiles：downloadedPaths 有值就用它，没有才 absolutize 猜', () => {
    const fn = code.slice(code.indexOf('function absoluteFiles'), code.indexOf('function summarizeRun'));
    expect(fn).toContain('realPaths');
    expect(fn).toContain('map(absolutize)');
  });

  it('summarizeRun（get_runs）与 run_script 返回都走 absoluteFiles', () => {
    expect(code).toMatch(/files: absoluteFiles\(run\.downloadedFiles, run\.downloadedPaths\)/);
    expect(code).toMatch(/files: absoluteFiles\(result\.downloadedFiles \?\? \[\], result\.downloadedPaths\)/);
  });

  it('get_run_status 没在跑时透出 lastRun 的真实文件路径', () => {
    const block = code.slice(code.indexOf("case 'get_run_status'"), code.indexOf("case 'update_script_params'"));
    expect(block).toContain('lastRun');
    expect(block).toMatch(/absoluteFiles\(lastRun\.downloadedFiles \?\? \[\], lastRun\.downloadedPaths\)/);
  });
});
