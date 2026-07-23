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

/** findPage LIST 形态(阿里妈妈万相台等)按【报表日期】选行取下载 URL 的兜底。
 *
 *  背景:万相台异步导出有两种录制形态——① submit→按新 taskId poll getDownloadUrl→OSS
 *  (Carl 实测的这条,走 taskId 精确匹配,不需要本函数);② submit→下载列表 findPage
 *  (多行历史任务)→挑一行下。形态②里 taskId 若认不出,旧逻辑会抓列表第一条(往往是
 *  旧任务)→ 下到旧文件。本函数按 name/file/title 字段里的报表日期挑那条【新行】,取它的
 *  下载 URL;挑不到(该日期任务还没生成)→ null,调用方继续轮询、绝不抓旧行。
 *
 *  只碰文件名/标题类字段的日期——不看 createTime/gmtCreate(生成时间≠数据日期,06-03 的
 *  报表可能 06-04 才生成,拿生成时间匹配会张冠李戴,和 pickTaskIdByDate 同纪律)。
 *  ⚠️ 字面复制进 src/background/api-replay.ts 的 inTabReplay。改一边必须同步另一边。 */
export function pickListRowUrlByDate(obj: unknown, targetDate: string, opts: ExtractOpts): string | null {
  function findRowArray(o: unknown): Record<string, unknown>[] | null {
    if (Array.isArray(o)) {
      const objs = o.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
      if (objs.length > 0) return objs;
    }
    if (o && typeof o === 'object') {
      for (const v of Object.values(o as Record<string, unknown>)) {
        const r = findRowArray(v);
        if (r) return r;
      }
    }
    return null;
  }
  const rows = findRowArray(obj);
  if (!rows) return null;
  for (const row of rows) {
    const mentionsDate = Object.entries(row).some(
      ([k, v]) => /name|file|title/i.test(k) && typeof v === 'string' && v.includes(targetDate),
    );
    if (!mentionsDate) continue;
    const u = extractDownloadableUrl(row, opts);
    if (u) return u;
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
      if (/^(start|begin)/i.test(k) && !/compare/i.test(k) && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
        return v;
      }
    }
  } catch {
    // 非 JSON body，往下走正则兜底
  }
  const m = bodyText.match(/\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
}

/** 值联动兜底：unknown-token 异步导出（如 BigSeller getProgress.json）。
 *  当 findTaskId / shape-match / Case-B 全失败时用。
 *
 *  原理：录制时的 poll URL/body 里存着旧凭证（如 `progress:sale:after:<旧uuid>`），
 *  重放时新 submit 响应里有个「同前缀、仅尾部不同」的新凭证。按【值】把旧的整串
 *  换成新的——不依赖字段名、不依赖凭证格式、能穿透数组包装。
 *
 *  局限：只认「变化部分在尾部」的凭证（prefix:uuid 这类）；纯整串变化的凭证需要
 *  录制时的 submit 响应做精确联动，不在此处理。
 *
 *  候选旧凭证只从 poll body/URL 的【值】里取（不扫 key、不扫原文），并排除
 *  URL / 日期时间这类「会和别的值撞前缀但不是凭证」的串——避免误换字段名或日期。
 *
 *  @param recordedPollBody 录制的 poll 请求体（JSON 文本，可空）
 *  @param recordedPollUrl  录制的 poll URL（取 query 值）
 *  @param freshResponse    重放时新 submit 的响应（已 parse）
 *  @param recordedPollForm 录制的 poll 表单体（bodyFormData，可空）——BigSeller 这类
 *                          表单编码的 poll，凭证在这里而不在 bodyText
 *  @returns 需要替换的 {旧串→新串} 列表（可能为空）
 *
 *  ⚠️ 这段逻辑被字面复制进 src/background/api-replay.ts 的 inTabReplay。改一边必须同步另一边。 */
export function relinkOpaqueTokens(
  recordedPollBody: string | undefined,
  recordedPollUrl: string,
  freshResponse: unknown,
  recordedPollForm?: Record<string, string[]>,
): Array<{ from: string; to: string }> {
  function collectStrings(o: unknown, out: string[]): void {
    if (typeof o === 'string') { out.push(o); return; }
    if (!o || typeof o !== 'object') return;
    for (const v of Object.values(o as Record<string, unknown>)) collectStrings(v, out);
  }
  function commonPrefixLen(a: string, b: string): number {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return i;
  }
  const idLike = (s: string) => /^[0-9A-Za-z_-]*$/.test(s);
  // 像凭证的候选：≥16 字、不含空格、不是 URL、不是日期/时间（YYYY-MM-DD 开头）
  const tokenish = (v: string) =>
    v.length >= 16 && !v.includes(' ') && !v.startsWith('http') && !/^\d{4}-\d{2}-\d{2}/.test(v);

  const oldVals: string[] = [];
  if (recordedPollBody) {
    try { collectStrings(JSON.parse(recordedPollBody), oldVals); } catch { /* 非 JSON body */ }
  }
  if (recordedPollForm) {
    for (const vs of Object.values(recordedPollForm)) for (const v of vs) oldVals.push(v);
  }
  try {
    for (const v of new URL(recordedPollUrl).searchParams.values()) oldVals.push(v);
  } catch { /* 不可解析的 URL */ }
  const oldCandidates = oldVals.filter(tokenish);

  const freshStrings: string[] = [];
  collectStrings(freshResponse, freshStrings);

  const pairs: Array<{ from: string; to: string }> = [];
  const seen = new Set<string>();
  for (const oldVal of oldCandidates) {
    if (seen.has(oldVal)) continue;
    let best: { to: string; cp: number } | null = null;
    for (const newVal of freshStrings) {
      if (newVal === oldVal) { best = null; break; } // 已一致，无需换
      const cp = commonPrefixLen(oldVal, newVal);
      if (cp >= 12 && cp < oldVal.length
          && newVal.slice(cp).length > 0            // newVal 不能只是 oldVal 的纯前缀
          && idLike(oldVal.slice(cp)) && idLike(newVal.slice(cp))
          && (!best || cp > best.cp)) {
        best = { to: newVal, cp };
      }
    }
    if (best) { pairs.push({ from: oldVal, to: best.to }); seen.add(oldVal); }
  }
  return pairs;
}

/** 把 bodyFormData（Record<key, string[]>）编码成 application/x-www-form-urlencoded 串。
 *  BigSeller 这类表单编码的 poll：录制时 body 在 bodyFormData，重放发请求前要编回去。
 *  ⚠️ 字面复制进 src/background/api-replay.ts 的 inTabReplay（encodeForm）。改一边同步另一边。 */
export function encodeFormBody(form: Record<string, string[]>): string {
  const sp = new URLSearchParams();
  for (const [k, vs] of Object.entries(form)) for (const v of vs) sp.append(k, v);
  return sp.toString();
}

/** submit 业务错误是不是「重复提交任务」？
 *  淘宝星河 adstar：短时间内重复提交同参数导出任务，网关回
 *  `{"success":false,"resultCode":500,"bizErrorDesc":"重复提交任务，请到下载记录中查看！","bizErrorCode":3001}`
 *  ——任务已存在、文件就在下载记录里，正确动作是跳过 submit 直接轮询 filelink
 *  （带录制 idList，返回同一任务的新鲜签名 URL），不是判死。
 *  判定收窄：只认 bizErrorCode===3001 或消息字段含「重复提交」；其他业务错误
 *  （权限 / 参数错 / 频控）照旧判死走 fallback。
 *  ⚠️ 字面复制进 src/background/api-replay.ts 的 inTabReplay。改一边同步另一边。 */
export function isDuplicateTaskError(data: unknown): boolean {
  let hit = false;
  (function walk(o: unknown, depth: number): void {
    if (hit || depth > 4 || !o || typeof o !== 'object') return;
    const rec = o as Record<string, unknown>;
    const code = rec.bizErrorCode ?? rec.biz_error_code;
    if (code === 3001 || code === '3001') { hit = true; return; }
    for (const k of ['bizErrorDesc', 'biz_error_desc', 'errorMsg', 'error_msg', 'errorMessage', 'message', 'msg']) {
      const v = rec[k];
      if (typeof v === 'string' && v.includes('重复提交')) { hit = true; return; }
    }
    for (const v of Object.values(rec)) walk(v, depth + 1);
  })(data, 0);
  return hit;
}
