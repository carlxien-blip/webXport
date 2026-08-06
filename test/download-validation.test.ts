// 下载内容校验的行为锁（2026-08-06 生产实证：1688 用户拉单日拿到 0 字节 .txt，
// webXport 报 success，他折腾两天才反馈）。
//
// 两个洞：
//   洞 1 `downloads.ts` 小文件判定写的是 `fileSize > 0 && fileSize < 1000`——
//        0 字节时 `0 > 0` 为假，整个条件短路，**最异常的情况反而被放行**。
//   洞 2 只有 .xml/.html/.htm 算硬错扩展名，平台回 text/plain 时 Chrome 按 MIME
//        存成 .txt，照单全收。
//
// 修法不是往黑名单里再塞两个扩展名，而是反过来：**实际扩展名与期望不符即失败**，
// 只放行真实存在过的合法差异（表格类互换 + 京准通那条 csv→txt）。所以本测试的重点
// 不在「拦得住什么」，而在**不该拦的没拦**——误杀一条正常导出比漏判一次空文件更糟。

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { looksLikeFrozenUrlFailure } from '../src/shared/frozen-url';

// downloads.ts → runner.ts → platform-report.ts 在**模块加载时**就读
// chrome.runtime.getManifest()，所以 chrome 必须先于 import 存在。
// checkItem 本身是纯函数，一个 chrome API 都不碰。
vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '0.0.0-test' }) } });
const { checkItem } = await import('../src/background/downloads');

const __dirname = dirname(fileURLToPath(import.meta.url));

type Item = chrome.downloads.DownloadItem;

/** 一条下载完成记录。默认是「正常的 50KB xlsx」，测什么改什么。 */
function item(): Item {
  return {
    id: 1,
    state: 'complete',
    filename: '/Users/x/Downloads/webxport/报表/报表_2026-08-05.xlsx',
    fileSize: 50_000,
    bytesReceived: 50_000,
    error: undefined,
  } as unknown as Item;
}

/** 换文件名 + 大小两件事最常改，给个短手。 */
function dl(filename: string, fileSize: number, over: Partial<Item> = {}): Item {
  return { ...item(), filename, fileSize, bytesReceived: Math.max(fileSize, 0), ...over } as Item;
}

// ── 洞 1：空文件一律失败，不论期望什么扩展名 ────────────────────────
describe('0 字节一律判失败（洞 1）', () => {
  it('🔴 1688 那条：期望 .xls，拿到 0 字节 .txt', () => {
    const v = checkItem(dl('C:\\Users\\u\\Downloads\\webxport\\1688流量\\1688流量_2026-08-05.txt', 0), '.xls');
    expect(v.ok).toBe(false);
  });

  it.each([
    ['.xlsx', '/d/webxport/a/报表_2026-08-05.xlsx'],
    ['.xls', '/d/webxport/a/报表_2026-08-05.xls'],
    ['.csv', '/d/webxport/a/报表_2026-08-05.csv'],
    ['.zip', '/d/webxport/a/报表_2026-08-05.zip'],
    ['.pdf', '/d/webxport/a/报表_2026-08-05.pdf'],
    ['.txt', '/d/webxport/a/报表_2026-08-05.txt'],
  ])('期望 %s、实际同扩展名但 0 字节 → 失败', (ext, path) => {
    expect(checkItem(dl(path, 0), ext).ok).toBe(false);
  });

  it('期望扩展名压根没传（jdsz 那种 URL 末段没后缀）也拦得住 0 字节', () => {
    expect(checkItem(dl('/d/webxport/a/report', 0), '').ok).toBe(false);
  });

  it('文案说人话：说清是空的 + 下一步该干什么（手动导一次分诊）', () => {
    const v = checkItem(dl('/d/webxport/a/报表_2026-08-05.txt', 0), '.xls');
    expect(v.reason).toContain('空的');
    expect(v.reason).toContain('0 字节');
    expect(v.reason).toContain('手动导出');
    expect(v.reason).toContain('重录');
    // 技术信息（期望的格式）保留在后
    expect(v.reason).toContain('.xls');
  });

  it('🔴 Windows 路径分隔符不影响扩展名识别（受害用户就是 Windows）', () => {
    expect(checkItem(dl('E:\\下载总目录\\浏览器下载\\webxport\\a\\x_2026-08-05.txt', 0), '.xls').ok).toBe(false);
  });
});

// ── 洞 2：扩展名不符即失败（不再靠 .xml/.html 黑名单） ─────────────
describe('实际扩展名与期望不符 → 失败（洞 2）', () => {
  it('🔴 期望 .xls、拿到有内容的 .txt（平台回了一段 text/plain 错误信息）', () => {
    const v = checkItem(dl('/d/webxport/a/x_2026-08-05.txt', 320), '.xls');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('.txt');
    expect(v.reason).toContain('.xls');
  });

  it('期望 .xlsx、拿到 .json（接口错误体被当文件存下）', () => {
    expect(checkItem(dl('/d/webxport/a/x.json', 2_000), '.xlsx').ok).toBe(false);
  });

  it('期望 .xlsx、拿到 .pdf（不是表格家族，拦）', () => {
    expect(checkItem(dl('/d/webxport/a/x.pdf', 200_000), '.xlsx').ok).toBe(false);
  });

  it('期望扩展名拿不到时，文本类仍然拦得住（窄兜底）', () => {
    expect(checkItem(dl('/d/webxport/a/x.txt', 320), '').ok).toBe(false);
    expect(checkItem(dl('/d/webxport/a/x.json', 320), '').ok).toBe(false);
  });

  it('文案说人话：说清拿到的是什么 + 手动导一次分诊', () => {
    const v = checkItem(dl('/d/webxport/a/x_2026-08-05.txt', 320), '.xls');
    expect(v.reason).toContain('手动导出');
    expect(v.reason).toContain('重录');
    expect(v.reason).toContain('320 字节'); // 原始技术信息保留
  });
});

// ── 🔴 最要紧的一节：不该拦的没拦 ────────────────────────────────
describe('不误杀：真实存在的合法差异一律放行', () => {
  it('🔴 京准通：expectedExt 传的是不带点的 "csv"（runner.ts 那处调用），实际 .csv', () => {
    // 不做归一化的话这条每次都会被判成「扩展名不符」——把一个每天在跑的脚本打死。
    expect(checkItem(dl('/d/webxport/京准通/京准通_2026-08-05.csv', 12_000), 'csv').ok).toBe(true);
  });

  it('🔴 京准通：平台按 text/plain 发 CSV，Chrome 改名 .txt——内容已被 runner 先探过，放行', () => {
    expect(checkItem(dl('/d/webxport/京准通/京准通_2026-08-05.txt', 12_000), 'csv').ok).toBe(true);
  });

  it('🔴 录制时是 .xlsx、平台实际吐 .xls（1688 生意参谋就是 .xls）', () => {
    expect(checkItem(dl('/d/webxport/a/x_2026-08-05.xls', 60_000), '.xlsx').ok).toBe(true);
  });

  it('🔴 期望 .xlsx、平台给 .csv（同样是真数据）', () => {
    expect(checkItem(dl('/d/webxport/a/x_2026-08-05.csv', 60_000), '.xlsx').ok).toBe(true);
  });

  it('🔴 万相台 zip 解包：期望 .zip、落地 .xlsx', () => {
    expect(checkItem(dl('/d/webxport/a/x_2026-08-05.xlsx', 60_000), '.zip').ok).toBe(true);
  });

  it('🔴 期望 .xlsx、平台打包成 .zip', () => {
    expect(checkItem(dl('/d/webxport/a/x_2026-08-05.zip', 60_000), '.xlsx').ok).toBe(true);
  });

  it('期望扩展名大小写不一致（.XLSX / XLSX）不算不符', () => {
    expect(checkItem(dl('/d/webxport/a/x.xlsx', 60_000), '.XLSX').ok).toBe(true);
    expect(checkItem(dl('/d/webxport/a/x.xlsx', 60_000), 'XLSX').ok).toBe(true);
  });

  it('🔴 fileSize 未知（Chrome 给 -1）不当空文件判死', () => {
    expect(checkItem(dl('/d/webxport/a/x.xlsx', -1, { bytesReceived: 60_000 }), '.xlsx').ok).toBe(true);
  });

  it('fileSize 未知 + bytesReceived 也是 -1 → 拿不准就不判死', () => {
    expect(checkItem(dl('/d/webxport/a/x.xlsx', -1, { bytesReceived: -1 }), '.xlsx').ok).toBe(true);
  });

  it('正常 50KB xlsx / 12KB csv / 1MB zip 全放行', () => {
    expect(checkItem(dl('/d/webxport/a/x.xlsx', 50_000), '.xlsx').ok).toBe(true);
    expect(checkItem(dl('/d/webxport/a/x.csv', 12_000), '.csv').ok).toBe(true);
    expect(checkItem(dl('/d/webxport/a/x.zip', 1_000_000), '.zip').ok).toBe(true);
  });

  it('归档名带 uniquify 后缀「x (1).xlsx」不影响判定', () => {
    expect(checkItem(dl('/d/webxport/a/报表_2026-08-05 (1).xlsx', 50_000), '.xlsx').ok).toBe(true);
  });

  it('刚好 1000 字节的 xlsx 不算小文件（边界原样保留）', () => {
    expect(checkItem(dl('/d/webxport/a/x.xlsx', 1_000), '.xlsx').ok).toBe(true);
  });
});

// ── 旧行为不许漂（报错串是 frozen-url / 站侧分类器的输入） ──────────
describe('回归：原有三条判定和报错串原样', () => {
  it('Chrome 中止下载', () => {
    const v = checkItem({ ...item(), state: 'interrupted', error: 'SERVER_FORBIDDEN' } as Item, '.zip');
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('Chrome 中止下载：SERVER_FORBIDDEN');
  });

  it('.html 错误页：报错串保持「服务器返回 .html（期望 .zip）」，frozen-url 仍认得', () => {
    const v = checkItem(dl('/d/webxport/a/x.html', 900), '.zip');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('服务器返回 .html（期望 .zip）');
    expect(looksLikeFrozenUrlFailure('chain 1 下载校验失败：' + v.reason)).toBe(true);
  });

  it('46 字节 .zip：报错串保持「但文件只有 46 字节」，frozen-url 仍认得', () => {
    const v = checkItem(dl('/d/webxport/a/x.zip', 46), '.zip');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('但文件只有 46 字节');
    expect(looksLikeFrozenUrlFailure('chain 1 下载校验失败：' + v.reason)).toBe(true);
  });

  it('期望 .html 且真下到 .html → 另一条文案（录制时就已经失败）', () => {
    expect(checkItem(dl('/d/webxport/a/x.html', 900), '.html').reason).toContain('录制时可能就已经失败');
  });
});

// ── popup 展示层：新报错不能掉进「过会儿重试」那类无效建议 ──────────
// humanizeError 是 App.tsx 里的内部函数（引它要拽整个 React popup），照
// frozen-url.test.ts 的先例扫源码断言。
describe('humanizeError 认得新报错（App.tsx）', () => {
  const APP = readFileSync(join(__dirname, '..', 'src', 'popup', 'App.tsx'), 'utf8');
  const body = APP.slice(APP.indexOf('function humanizeError'));
  const fnBody = body
    .slice(0, body.indexOf('\n}\n') + 3)
    .split('\n')
    .filter(line => !/^\s*\/\//.test(line))
    .join('\n');

  it('新分支在的，且排在网络类「页面没连上 / 过会儿重试」之前', () => {
    const iNew = fnBody.indexOf('文件是空的');
    expect(iNew).toBeGreaterThan(-1);
    expect(iNew).toBeLessThan(fnBody.indexOf('Could not establish connection'));
    expect(iNew).toBeLessThan(fnBody.indexOf('Chrome 中止下载'));
  });

  it('登录 / 死链两条仍排在它前面（优先级不动）', () => {
    expect(fnBody.indexOf('must login')).toBeLessThan(fnBody.indexOf('文件是空的'));
    expect(fnBody.indexOf('isFrozenUrlErrorText')).toBeLessThan(fnBody.indexOf('文件是空的'));
  });

  it('两条新报错串真能被那个分支的正则匹配上（不是写了个匹配不到的分支）', () => {
    const re = /文件是空的|不是期望的 \.|平台返回的多半是一段错误信息/;
    const empty = checkItem(dl('/d/webxport/a/x.txt', 0), '.xls').reason!;
    const wrongExt = checkItem(dl('/d/webxport/a/x.txt', 320), '.xls').reason!;
    expect(re.test('chain 1 下载校验失败：' + empty)).toBe(true);
    expect(re.test('chain 1 下载校验失败：' + wrongExt)).toBe(true);
    // 该正则原文确实写在 App.tsx 里（防止这里自己造一个跟线上不一样的正则）
    expect(fnBody).toContain('文件是空的|不是期望的 \\.|平台返回的多半是一段错误信息');
  });
});
