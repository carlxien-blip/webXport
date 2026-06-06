// URL 提取工具：从平台 API 响应里找出可下载的文件 URL。
//
// 之前作为闭包写在 api-replay.ts 里，不能独立单测。
// 抽出来后用于：
//   - poll 拿到响应 → 找出 fileUrl（jdsz.jd.com 用 //host/path 协议相对 URL，
//     之前会被 `!startsWith('//')` 排除，导致 poll 永远找不到 URL→ 超时报错）
//   - submit 响应里直接带 URL 的也走这里
//
// 关键约束：
//   - 接受 `https://...`、`//host/...`、`/path...`（解析为绝对 URL）
//   - 拒绝其他字符串（避免把无关字段当成 URL 误下）
//   - 递归搜对象，但只匹配「已知 URL 字段名」或「明显的文件 URL」（带扩展名 / CDN 域名 / 签名参数）

/**
 * 把任意形态 URL 转成绝对 URL。
 *   - `https://host/path` → 原样
 *   - `//host/path` → `https://host/path`（协议相对，京东 CDN 常用）
 *   - `/api/path` → `${submitOrigin}/api/path`（路径相对）
 *   - 其他 → 原样（fetch 会失败，由上层报错）
 */
export function resolveUrl(u: string, submitOrigin: string): string {
  if (/^https?:\/\//.test(u)) return u;
  if (u.startsWith('//') && u.length > 2) return 'https:' + u;
  // 路径相对：明确排除 `//` 开头（要么是上面已经处理过的有效协议相对，要么是无意义的 `//`）
  if (u.startsWith('/') && !u.startsWith('//') && submitOrigin) return submitOrigin + u;
  return u;
}

export interface ExtractOpts {
  /** 用于解析 `/path...` 形态相对 URL 的源站 */
  submitOrigin: string;
  /** 已知的 URL 字段名清单（来自 rules.ts keyLists.downloadableUrlKeys） */
  keys: readonly string[];
}

/**
 * 在任意 JSON 对象里递归搜可下载 URL。
 * 顺序：
 *   1. 直接是字符串：检查格式 + 内容（扩展名 / CDN / 签名参数）
 *   2. 是对象：先按已知字段名找；找不到再递归搜所有 value
 */
export function extractDownloadableUrl(obj: unknown, opts: ExtractOpts): string | null {
  if (obj === null || obj === undefined) return null;

  if (typeof obj === 'string') {
    const isAbs = /^https?:\/\//.test(obj);
    const isProtoRel = obj.startsWith('//') && obj.length > 2;
    const isPath = obj.startsWith('/') && obj.length > 1 && !obj.startsWith('//');
    if (!isAbs && !isProtoRel && !isPath) return null;
    if (/\.(xlsx?|csv|pdf|zip|docx?)(\?|$)/i.test(obj)) return resolveUrl(obj, opts.submitOrigin);
    if (/\.(oss|cos|s3|cloudfront|qcloud|amazonaws|cdn)\./i.test(obj)) return resolveUrl(obj, opts.submitOrigin);
    if (/[?&](Signature|Expires|sign|signature)=/i.test(obj)) return resolveUrl(obj, opts.submitOrigin);
    return null;
  }

  if (typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;

  // 优先按已知字段名找 —— 这些字段语义就是 URL
  for (const k of opts.keys) {
    const v = o[k];
    if (typeof v !== 'string') continue;
    if (/^https?:\/\//.test(v)) return v;
    if (v.startsWith('//') && v.length > 2) return resolveUrl(v, opts.submitOrigin);
    if (v.startsWith('/') && v.length > 1) return resolveUrl(v, opts.submitOrigin);
  }

  // 兜底：递归搜所有 value
  for (const v of Object.values(o)) {
    const found = extractDownloadableUrl(v, opts);
    if (found) return found;
  }
  return null;
}

/**
 * 判断响应是不是「列表型」（多任务并存，要按 task_id 匹配）vs「单任务型」（直接取任何 URL）。
 *
 * 列表型 = 数组里 ≥2 个对象都带 id-like 字段。
 * 之前用的「随便一个 6+ 位数字 = list」启发式有 false positive（OSS URL 里 Expires=1778... 都中招）。
 */
export function isListyResponse(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    if (obj.length < 2) return false;
    let withId = 0;
    for (const item of obj) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        for (const k of ['id', 'task_id', 'taskId', 'report_id', 'reportId', 'job_id', 'jobId', 'export_id', 'exportId']) {
          if (rec[k] !== undefined) { withId++; break; }
        }
      }
    }
    return withId >= 2;
  }
  for (const v of Object.values(obj as Record<string, unknown>)) {
    if (isListyResponse(v)) return true;
  }
  return false;
}

/**
 * 列表型响应里找匹配指定 taskId 的子树，再从那个子树里找 URL。
 * 返回 found=true + url=null 表示「找到任务但 URL 还没出来」（继续轮询）。
 */
export function findUrlForTask(
  obj: unknown,
  taskId: string,
  opts: ExtractOpts,
): { found: boolean; url: string | null } {
  function objMentionsTaskId(o: unknown): boolean {
    if (!o || typeof o !== 'object') return false;
    const rec = o as Record<string, unknown>;
    for (const v of Object.values(rec)) {
      if (v === taskId) return true;
      if (typeof v === 'number' && String(v) === taskId) return true;
    }
    return false;
  }
  function searchSubtree(o: unknown): { found: boolean; url: string | null } {
    if (!o || typeof o !== 'object') return { found: false, url: null };
    if (objMentionsTaskId(o)) {
      const u = extractDownloadableUrl(o, opts);
      return { found: true, url: u };
    }
    const entries = Array.isArray(o) ? o : Object.values(o as Record<string, unknown>);
    for (const v of entries) {
      const r = searchSubtree(v);
      if (r.found) return r;
    }
    return { found: false, url: null };
  }
  return searchSubtree(obj);
}

/** 从录制的 poll / final URL 里捞出录制时那个长数字任务 ID（snowflake 风格，≥16 位）。
 *  京东商智这类导出把 taskId 焊在 URL 里：
 *    poll  getFileLink.ajax?taskId=2444174730864615424
 *    final storage.jd.com/sz-store/jdsz/2444174730864615424/...
 *  我们用它的「位数」当模板，去 submit 响应里认新任务 ID（见 findTaskIdByShape）。 */
export function recordedLongId(urls: string[]): string | null {
  for (const u of urls) {
    const m = (u || '').match(/\d{16,}/);
    if (m) return m[0];
  }
  return null;
}

/** submit 响应里按「和录制 taskId 同样位数、但值不同」认新任务 ID。
 *
 *  为什么不解析 JSON 再找字段：京东 taskId 是 19 位，超过 JS 安全整数（2^53≈16 位），
 *  JSON.parse 当成 number 会丢精度（...615424 → ...615400）。所以**直接在原始响应文本上
 *  正则**——数字/字符串两种返回方式都稳，且字段名叫什么都无所谓。
 *
 *  只在 findTaskId（关键字白名单 + hex）扑空时兜底用——不打扰已经能正常识别的平台。
 *  锚定在录制 taskId 的精确位数上，把误命中（时间戳 13 位 / 商品 ID 10 位）挡在外面。 */
/** 异步「下载中心列表」模式：submit 只建任务、不回 taskId，taskId 要从下载中心列表
 *  按日期捞（京东商智 jdsz）。在列表响应里找 taskName/name 含 targetDate、且最靠前
 *  （列表通常时间倒序＝最新在前）那条任务的 id。
 *  返回 null = 列表里还没出现该日期的任务（继续轮询）。 */
export function pickTaskIdByDate(obj: unknown, targetDate: string, taskIdKeys: string[]): string | null {
  function findTaskArray(o: unknown): Record<string, unknown>[] | null {
    if (Array.isArray(o)) {
      const objs = o.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
      if (objs.length > 0 && objs.some(x => taskIdKeys.some(k => k in x))) return objs;
    }
    if (o && typeof o === 'object') {
      for (const v of Object.values(o as Record<string, unknown>)) {
        const r = findTaskArray(v);
        if (r) return r;
      }
    }
    return null;
  }
  const tasks = findTaskArray(obj);
  if (!tasks) return null;
  for (const t of tasks) {
    // 只在「文件名」类字段里匹配数据日期——不能碰 createTime/modifiedTime：06-03 的数据
    // 可能是 06-04 才生成的，拿生成时间匹配会张冠李戴。
    const mentionsDate = Object.entries(t).some(
      ([k, v]) => /name|file|title/i.test(k) && typeof v === 'string' && v.includes(targetDate),
    );
    if (!mentionsDate) continue;
    for (const k of taskIdKeys) {
      const v = t[k];
      if (typeof v === 'string' && v.length > 0) return v;
      if (typeof v === 'number' && Number.isInteger(v)) return String(v);
    }
  }
  return null;
}

export function findTaskIdByShape(rawResponseText: string, recordedId: string): string | null {
  if (!recordedId) return null;
  // 负向边界：只认正好 recordedId.length 位的完整数字，别把更长数字的子串切出来当 taskId。
  const re = new RegExp(`(?<!\\d)\\d{${recordedId.length}}(?!\\d)`, 'g');
  for (const m of rawResponseText.match(re) || []) {
    if (m !== recordedId) return m;
  }
  return null;
}

/** 京东商智下载中心：从录制的 getFileLink poll URL 推导出兄弟「列表」接口 getTaskList。
 *    .../downloadCenter/getFileLink.ajax?taskId=X  →  .../downloadCenter/getTaskList.ajax
 *  submit 不返回 taskId，得调这个列表接口按日期捞。返回 null = 不是这个模式（非京东/没录到 getFileLink）。 */
export function jdTaskListUrl(pollUrls: string[]): string | null {
  for (const u of pollUrls) {
    if (/\/downloadCenter\/getFileLink\b/.test(u || '')) {
      try {
        const url = new URL(u);
        url.pathname = url.pathname.replace(/getFileLink(\.ajax)?$/, 'getTaskList$1');
        url.search = '';
        return url.toString();
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** 从（已替换好日期的）submit body 里取「报表日期」——用来跟下载中心 taskName 里的
 *  日期范围匹配。优先取 start/begin 类字段（报表区间，不是 compare 对比区间）；
 *  取不到就退回 body 里第一个 YYYY-MM-DD。 */
export function reportDateFromBody(bodyText: string | undefined): string | null {
  if (!bodyText) return null;
  try {
    const obj = JSON.parse(bodyText) as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      if (/^(start|begin)/i.test(k) && /compare/i.test(k) === false && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
        return v;
      }
    }
  } catch {
    // 非 JSON body，往下走正则兜底
  }
  const m = bodyText.match(/\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
}
