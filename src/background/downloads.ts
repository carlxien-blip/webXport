import { getActiveSession, noteDownload } from './runner';
import { extractBusinessDateRange } from '../shared/filename-date';
import { readSettings } from './platform-report';

const DEFAULT_ROOT_FOLDER = 'webxport';

/** 用户配置的下载子目录（清洗后）。缓存在内存里——onDeterminingFilename 的
 *  suggest 必须同步调用，等不了 storage。SW 启动时读一次，settings 变了跟着刷。 */
let downloadRootCache = DEFAULT_ROOT_FOLDER;

/** 把用户填的下载位置清洗成 chrome.downloads 能接受的**下载目录内相对路径**。
 *  🔴 chrome.downloads API 的硬边界：suggest()/download() 的 filename 只能是
 *  Chrome「下载内容位置」里面的相对路径——绝对路径、`..` 越界一律非法（会整个
 *  下载报错）。所以这里只做子目录：按 / 和 \ 切段，每段去掉非法字符，丢掉
 *  空段 / `.` / `..`，剩不下东西就回默认 "webxport"（= 不配置行为零变化）。 */
export function sanitizeDownloadRoot(raw: string | undefined): string {
  const segs = (raw ?? '')
    .split(/[/\\]+/)
    .map((s) => s.replace(/[:*?"<>|]/g, '_').trim())
    .filter((s) => s !== '' && s !== '.' && s !== '..');
  return segs.join('/') || DEFAULT_ROOT_FOLDER;
}

async function refreshDownloadRoot(): Promise<void> {
  try {
    downloadRootCache = sanitizeDownloadRoot((await readSettings()).downloadRoot);
  } catch {
    downloadRootCache = DEFAULT_ROOT_FOLDER;
  }
}

export function initDownloads(): void {
  void refreshDownloadRoot();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['webxport.settings']) void refreshDownloadRoot();
  });
  chrome.downloads.onCreated.addListener((item) => {
    console.log('[webxport] download created:', item.id, 'url:', item.url?.slice(0, 80), 'filename:', item.filename, 'state:', item.state);
  });

  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    console.log('[webxport] determining filename for:', item.id, 'original:', item.filename);
    const session = getActiveSession();
    if (!session) {
      console.log('[webxport] no active session, letting Chrome use default filename');
      suggest();
      return;
    }
    const sub = sanitize(session.script.archive.folderName || session.script.name || 'unnamed');

    // For API replay (data: URL), Chrome generates a generic name (e.g. "下载") with
    // no extension. Use the chain's recorded filename to recover the real extension —
    // but only if Chrome's name has no extension. (Runner may have passed an explicit
    // filename, e.g. when it unwrapped a zip → xlsx; trust that over the recording.)
    // 平台自己给的名字（Content-Disposition），改名前先留一份 —— runner 的
    // 「拉到旧数据」检测只认它当证据（请求 URL / 录制文件名都证明不了这次拿到了什么）。
    const deliveredName = item.filename.split(/[/\\]/).pop() ?? item.filename;
    let origBase = deliveredName;
    if (!extractExt(origBase) && session.mode === 'api' && session.script.apiChains?.length) {
      const chainIdx = session.downloadedFiles.length;
      // Runner-set override (e.g. unzipped xlsx) wins over the chain's recorded filename
      const override = session.apiFilenameOverrides[chainIdx];
      if (override) {
        origBase = override;
      } else {
        const chain = session.script.apiChains[chainIdx];
        if (chain?.downloadFilename) {
          origBase = chain.downloadFilename;
        }
      }
    }
    const ext = extractExt(origBase);
    const seq = session.downloadedFiles.length;
    const suffix = seq > 0 ? `_${seq + 1}` : '';
    // 业务日期优先级：
    //   1. AI / scheduler 传的 resolvedParamValues 里有 begin/end—— 这是最权威的
    //      （拉历史数据时 AI 知道自己要的是哪天，归档名直接用那天）
    //   2. 平台 filename 里能抠出日期（Shopee "...2026_05_13-2026_05_16.csv"）
    //   3. 都没有 → 退到今天
    const userRange = extractUserDateRange(session.resolvedParamValues);
    const range = userRange ?? extractBusinessDateRange(origBase);
    const dateLabel = range
      ? (range.begin === range.end ? range.begin : `${range.begin}_to_${range.end}`)
      : todayLocal();
    const newBase = `${sub}_${dateLabel}${suffix}${ext}`;
    const filename = `${downloadRootCache}/${sub}/${newBase}`;
    console.log('[webxport] redirecting download to:', filename);
    suggest({ filename, conflictAction: 'uniquify' });
    // download id 也记下来：click 路径跑完要按 id 回查「这文件是不是 0 字节」
    // （那条路没有 apiChains、拿不到期望格式，只做这一项）。
    noteDownload(filename, deliveredName, item.id);
  });
}

function extractExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i).toLowerCase() : '';
}

// ─────────────────────────────────────────────────────────────────────
// 下载完成后的内容校验
//
// chrome.downloads.download 的 Promise 在 Chrome 接收下载请求时就 resolve，
// 不代表服务器实际返回的内容是我们要的（服务器可能 200 OK 返回 XML 错误页，
// Chrome 按 Content-Type 把扩展名重写成 .xml）。这里在下载真正完成后再
// 看一眼扩展名 / 大小，区分"真下到 xlsx"和"下到错误页"。
// ─────────────────────────────────────────────────────────────────────

export interface DownloadValidation {
  ok: boolean;
  reason?: string;
  /** 「确认是 0 字节」——只有真查到一条已完成、大小确实为 0 的记录才为 true。
   *  超时 / 查不到 / 大小未知一律不打这个标。click 路径只认它（见
   *  `runner.ts` click 分支：那条路拿不到期望格式，扩展名一项不做）。 */
  empty?: boolean;
}

/** Hard-error extensions: virtually never legitimate for data exports.
 *  If server returns text/html or text/xml, Chrome sniffs MIME and saves
 *  with these extensions even if we suggested .xlsx. */
const HARD_ERROR_EXTS = new Set(['.xml', '.html', '.htm']);
/** Binary export formats. If file ends in one of these but is suspiciously
 *  small (< 1KB), it's almost certainly an error payload masquerading. */
const BINARY_EXPECTED_EXTS = new Set(['.xlsx', '.xls', '.pdf', '.zip']);
/** 表格类导出互认组：平台给的实际格式和录制时那次不一样，但**仍然是真数据**。
 *  真实存在的差异（别误杀）：
 *   - 录制时抓到 .xlsx、平台后来改吐 .xls（1688 生意参谋就是 .xls）；
 *   - 万相台把 xlsx 打成 .zip；runner 解包后又变回 .xlsx（`runner.ts` 的 apiFilenameOverrides）；
 *   - 平台按 csv 出数据、录制名却是 .xlsx。
 *  组内互换一律放行，组外（.txt/.json/.html 这些）才拦。 */
const SPREADSHEET_EXTS = new Set(['.xlsx', '.xls', '.xlsm', '.csv', '.zip']);
/** 文本类：几乎只在平台回错误信息（或空响应）时出现，Chrome 按 MIME 命名成这个。 */
const TEXT_PAYLOAD_EXTS = new Set(['.txt', '.json']);

/** 期望扩展名统一成 `.xxx` 小写形式。
 *  调用方给的形式不统一：`runner.ts:948`（京准通）传的是不带点的 `'csv'`，
 *  另外两处传 `extractExt()` 的 `.xlsx`。不归一化就会把京准通每次都误判成扩展名不符。 */
function normalizeExt(ext: string): string {
  const e = (ext || '').trim().toLowerCase();
  if (!e) return '';
  return e.startsWith('.') ? e : '.' + e;
}

/** 实际扩展名与期望不同，但属于合法差异吗？ */
function isAcceptableExtSwap(expectedExt: string, actualExt: string): boolean {
  if (SPREADSHEET_EXTS.has(expectedExt) && SPREADSHEET_EXTS.has(actualExt)) return true;
  // 京准通：urlCsv 那条路已经先探过内容确认是 CSV（`runner.ts` 的 looksCsv），
  // 平台按 text/plain 发时 Chrome 会把它命名成 .txt，内容仍是真数据，别误杀。
  if (expectedExt === '.csv' && actualExt === '.txt') return true;
  return false;
}

export function waitForDownloadValidation(
  id: number,
  expectedExt: string,
  timeoutMs = 60_000
): Promise<DownloadValidation> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (v: DownloadValidation) => {
      if (settled) return;
      settled = true;
      chrome.downloads.onChanged.removeListener(handler);
      clearTimeout(timer);
      resolve(v);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, reason: `下载等待超时（${timeoutMs}ms）` });
    }, timeoutMs);

    const handler = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id !== id || !delta.state) return;
      const s = delta.state.current;
      if (s !== 'complete' && s !== 'interrupted') return;
      chrome.downloads.search({ id }, items => {
        finish(items[0] ? checkItem(items[0], expectedExt) : { ok: false, reason: '下载完成但 search 找不到记录' });
      });
    };
    chrome.downloads.onChanged.addListener(handler);

    // 可能在我们注册 listener 前下载就已经完成（data: URL 很快），先查一次。
    chrome.downloads.search({ id }, items => {
      const item = items[0];
      if (item && (item.state === 'complete' || item.state === 'interrupted')) {
        finish(checkItem(item, expectedExt));
      }
    });
  });
}

/** click 路径专用的收口：一次 run 下了 n 个文件，把 n 个校验结果收拢成
 *  「要不要判这次失败」。命中返回给用户看的那句话，不命中返回 null。
 *
 *  🔴 两条都是「宁可漏判不可误判」的直接体现：
 *   ① 只认 `empty === true`（确认查到一条已完成、大小为 0 的记录）。超时 / 查不到 /
 *      大小未知都不算，扩展名那些判定在这条路上一概不看（click 拿不到期望格式）。
 *   ② **所有文件都空**才判失败。只要有一个文件有内容，这次导出就是拿到数据了。
 *
 *  `totalFiles` = 这次 run 一共下了几个文件（默认 = 查了几个）。**分母必须是全部文件，
 *  不是「查得到 download id 的那些」**：少查一个就证不了「全都空」，整项跳过。
 *  今天 `noteDownload` 全仓只有 downloads.ts 一个调用点、id 必然有值，但这个不变量得有
 *  东西守着——哪天多一个不传 id 的调用点，规则会悄悄退化成「拿得到 id 的都空就判失败」，
 *  于是「一个有内容但 id 未知 + 一个 0 字节」被判失败，正好是最想避免的那种误杀。 */
export function emptyDownloadFailure(checks: DownloadValidation[], totalFiles = checks.length): string | null {
  if (checks.length === 0) return null;
  if (checks.length !== totalFiles) return null;
  if (!checks.every(v => v.empty === true)) return null;
  return checks[0].reason ?? '下载下来的文件是空的（0 字节），平台这次没给出数据。';
}

export function checkItem(item: chrome.downloads.DownloadItem, expectedExtRaw: string): DownloadValidation {
  if (item.state === 'interrupted') {
    return { ok: false, reason: `Chrome 中止下载：${item.error || 'unknown'}` };
  }
  const expectedExt = normalizeExt(expectedExtRaw);
  const actualExt = extractExt(item.filename.split(/[/\\]/).pop() ?? '');
  // fileSize 拿不到时 Chrome 给 -1（不是 0）。-1 = 不知道，不能当空文件判死；
  // 退到 bytesReceived 再看一眼，两个都不知道就跳过大小这两条检查。
  const size = item.fileSize >= 0 ? item.fileSize : (item.bytesReceived ?? -1);
  if (HARD_ERROR_EXTS.has(actualExt)) {
    const overrode = expectedExt && expectedExt !== actualExt;
    return {
      ok: false,
      reason: overrode
        ? `服务器返回 ${actualExt}（期望 ${expectedExt}）——多半是错误页或鉴权失败`
        : `下载到 ${actualExt} 文件——多半是服务器错误页（录制时可能就已经失败）`,
    };
  }
  // 空文件一律判失败，不看扩展名。
  // 老写法是 `item.fileSize > 0 && item.fileSize < 1000`，0 字节 `0 > 0` 为假直接放行，
  // 于是「平台没给数据」这种最该报错的情况反而记成 success（2026-08-06 生产实证：
  // 1688 用户拉单日拿到 0 字节 .txt，webXport 报成功，他折腾两天才反馈）。
  if (size === 0) {
    return {
      ok: false,
      empty: true,
      reason:
        `下载下来的文件是空的（0 字节${expectedExt ? `，期望 ${expectedExt}` : ''}），平台这次没给出数据。` +
        `先自己在这个平台后台手动导出同一天试试：手动也是空的，就是平台这天没数据；` +
        `手动能导出，就是脚本录的那条路失效了，重录一次。`,
    };
  }
  // 实际扩展名和期望的不是一回事 = 平台返回的不是数据文件（最常见是回了一段 text/plain
  // 错误信息，Chrome 按 MIME 存成 .txt）。表格类互换（.xlsx/.xls/.csv/.zip）不算，见
  // isAcceptableExtSwap，那些是真实存在的合法差异。
  const swapOk = isAcceptableExtSwap(expectedExt, actualExt);
  const mismatched = !!expectedExt && !!actualExt && actualExt !== expectedExt && !swapOk;
  // 期望扩展名拿不到时（比如下载 URL 末段没有后缀）也认一条窄的：拿到的是文本类。
  const textPayload = TEXT_PAYLOAD_EXTS.has(actualExt) && actualExt !== expectedExt && !swapOk;
  if (mismatched || textPayload) {
    return {
      ok: false,
      reason:
        `下载下来的是 ${actualExt} 文件${expectedExt ? `，不是期望的 ${expectedExt}` : ''}（${size >= 0 ? size : '未知'} 字节），` +
        `平台返回的多半是一段错误信息，不是数据。` +
        `先自己在这个平台后台手动导出一次：手动能拿到文件，就重录一次脚本；手动也拿不到，多半是登录态过期或者这个日期平台没数据。`,
    };
  }
  if (BINARY_EXPECTED_EXTS.has(expectedExt) && size > 0 && size < 1000) {
    return { ok: false, reason: `期望 ${expectedExt} 但文件只有 ${size} 字节，多半是错误响应` };
  }
  return { ok: true };
}

function sanitize(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, '_').trim() || 'unnamed';
}

function todayLocal(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** 从 resolvedParamValues 里抠 begin/end 日期对——AI 传了什么日期就用什么。
 *  Begin/end 名字按 api-params 里约定的写法尝试，找不到就返 null。
 *  values 是 YYYY-MM-DD 格式（resolveValues 统一这个 canonical 形式）。 */
function extractUserDateRange(values?: Record<string, string>): { begin: string; end: string } | null {
  if (!values) return null;
  const beginKeys = ['begin_date', 'begin', 'start_date', 'start', 'date_from', 'from_date', 'from'];
  const endKeys = ['end_date', 'end', 'date_to', 'to_date', 'to', 'until'];
  let begin: string | undefined;
  let end: string | undefined;
  for (const k of beginKeys) {
    if (values[k]) { begin = values[k]; break; }
  }
  for (const k of endKeys) {
    if (values[k]) { end = values[k]; break; }
  }
  if (!begin || !end) return null;
  // 只接受 YYYY-MM-DD —— 防 unix 时间戳等怪格式污染文件名
  if (!/^\d{4}-\d{2}-\d{2}$/.test(begin) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return null;
  return { begin, end };
}

