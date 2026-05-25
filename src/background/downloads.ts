import { getActiveSession, noteDownload } from './runner';
import { extractBusinessDateRange } from '../shared/filename-date';

const ROOT_FOLDER = 'webxport';

export function initDownloads(): void {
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
    let origBase = item.filename.split(/[/\\]/).pop() ?? item.filename;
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
    const filename = `${ROOT_FOLDER}/${sub}/${newBase}`;
    console.log('[webxport] redirecting download to:', filename);
    suggest({ filename, conflictAction: 'uniquify' });
    noteDownload(filename);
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
}

/** Hard-error extensions: virtually never legitimate for data exports.
 *  If server returns text/html or text/xml, Chrome sniffs MIME and saves
 *  with these extensions even if we suggested .xlsx. */
const HARD_ERROR_EXTS = new Set(['.xml', '.html', '.htm']);
/** Binary export formats. If file ends in one of these but is suspiciously
 *  small (< 1KB), it's almost certainly an error payload masquerading. */
const BINARY_EXPECTED_EXTS = new Set(['.xlsx', '.xls', '.pdf', '.zip']);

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

function checkItem(item: chrome.downloads.DownloadItem, expectedExt: string): DownloadValidation {
  if (item.state === 'interrupted') {
    return { ok: false, reason: `Chrome 中止下载：${item.error || 'unknown'}` };
  }
  const actualExt = extractExt(item.filename.split(/[/\\]/).pop() ?? '');
  if (HARD_ERROR_EXTS.has(actualExt)) {
    const overrode = expectedExt && expectedExt !== actualExt;
    return {
      ok: false,
      reason: overrode
        ? `服务器返回 ${actualExt}（期望 ${expectedExt}）——多半是错误页或鉴权失败`
        : `下载到 ${actualExt} 文件——多半是服务器错误页（录制时可能就已经失败）`,
    };
  }
  if (BINARY_EXPECTED_EXTS.has(expectedExt) && item.fileSize > 0 && item.fileSize < 1000) {
    return { ok: false, reason: `期望 ${expectedExt} 但文件只有 ${item.fileSize} 字节，多半是错误响应` };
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

