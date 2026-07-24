// DOM 表格读取(2026-07-23,「抓纯数据接口(无下载)」DOM 路线 MVP)。
//
// 读页面上【已渲染】的数据表 → 结构化行×格 → CSV。零额外网络请求(数据已在 DOM),
// 对风控最友好(不发接口请求、不签名),完全绕开 sign 问题。见 STATUS scoping「🧭 DOM 读取路线」。
//
// 纯函数,可 jsdom 单测。DOM 遍历只依赖标准 Element API(querySelectorAll/textContent),
// 优先锚【语义/ARIA 结构】(<table>/<thead>/<tbody>/<tr>/<th>/<td> 或
// role=grid/row/columnheader/gridcell/cell)而非哈希 class——远比阿里系随机 class 稳。
//
// 🔴 已知局限(MVP):单元格截断值(展示成「…」、完整值只在 tooltip)如实 dump 原文,
// 不去 tooltip 捞完整值。数值清洗(1,083.00→1083 / +96.20%→0.962)留二期。

export interface TableData {
  /** 表头列名(可能为空——无表头时输出端自动补「列1..列N」)。 */
  headers: string[];
  /** 数据行,每行是各单元格的可见文本(原样,截断 `…` 保留)。 */
  rows: string[][];
}

/** 单元格/表头可见文本:折叠空白、trim。截断的 `…` 原样保留(不去 tooltip 捞)。 */
export function cellText(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const HEADER_CELL_SEL = 'th, [role="columnheader"]';
const DATA_CELL_SEL = 'td, [role="gridcell"], [role="cell"]';
// div-grid(阿里系 sycm 商品排行这类:没有 <table>/role,行列全是带 class 的 <div>)兜底选择器。
// 对照现成更宽的启发式 runner.ts:605 clickReadyDownloadForDate 的 'tr,[class*="row"],li'——
// MVP 之前只认标准结构丢了这个宽度,导致 sycm div-grid 读出 0 行(2026-07-24 端到端栽点)。
const CLASS_ROW_SEL = '[class*="row" i]';
const CLASS_CELL_SEL = '[class*="cell" i], [class*="col" i]';
// 表头行判定(div-grid 用):class 含 head / columnheader / th 词元。
const HEADER_CLASS_RE = /head|columnheader|(^|[\s_-])th($|[\s_-])/i;

function textsOf(els: ArrayLike<Element>): string[] {
  return Array.from(els, cellText);
}

/** 是否表头行:① 标准——有 th/columnheader 且无数据单元格;② div-grid——class 命中表头词元。 */
function isHeaderRow(row: Element): boolean {
  const hasHeader = row.querySelector(HEADER_CELL_SEL) !== null;
  const hasData = row.querySelector(DATA_CELL_SEL) !== null;
  if (hasHeader && !hasData) return true;
  return HEADER_CLASS_RE.test(row.getAttribute('class') ?? '');
}

/** 一行里数一数「像单元格」的个数:标准 td/th/gridcell 优先,否则 class 含 cell/col,否则直接子元素。
 *  用于 div-grid 下过滤掉「class 恰好含 row 但其实不是数据行」的元素(要求 ≥2 格)。 */
function cellCountOf(row: Element): number {
  const std = row.querySelectorAll(`${DATA_CELL_SEL}, ${HEADER_CELL_SEL}`).length;
  if (std > 0) return std;
  const cls = row.querySelectorAll(CLASS_CELL_SEL).length;
  if (cls > 0) return cls;
  return row.children.length;
}

/** 读一行的各单元格文本:标准 td/th/gridcell 优先 → class 含 cell/col → 退回直接子元素。 */
function rowCells(row: Element): string[] {
  const std = row.querySelectorAll(`${DATA_CELL_SEL}, ${HEADER_CELL_SEL}`);
  if (std.length > 0) return textsOf(std);
  const cls = row.querySelectorAll(CLASS_CELL_SEL);
  if (cls.length > 0) return textsOf(cls);
  return Array.from(row.children, cellText);
}

/** el 到 root 之间(不含 root)有没有也匹配 sel 的祖先——用于 div-grid 只取【最外层】行,不重复嵌套。 */
function hasAncestorWithin(el: Element, root: Element, sel: string): boolean {
  let p = el.parentElement;
  while (p && p !== root) {
    if (p.matches(sel)) return true;
    p = p.parentElement;
  }
  return false;
}

/** 收集所有行元素,按稳定度分层:原生 tbody tr → 原生 tr → ARIA role=row → div-grid class 行(兜底)。 */
function collectRows(root: Element): Element[] {
  const tbody = root.querySelector('tbody');
  if (tbody) {
    const rs = Array.from(tbody.querySelectorAll('tr, [role="row"]'));
    if (rs.length > 0) return rs;
  }
  const trs = Array.from(root.querySelectorAll('tr'));
  if (trs.length > 0) return trs;
  const ariaRows = Array.from(root.querySelectorAll('[role="row"]'));
  if (ariaRows.length > 0) return ariaRows;
  // div-grid 兜底:最外层、含 ≥2 格的 class 行(排除 root 自身、排除嵌套行、排除 arrow/borrow 等误命中)
  return Array.from(root.querySelectorAll(CLASS_ROW_SEL))
    .filter(el => el !== root)
    .filter(el => !hasAncestorWithin(el, root, CLASS_ROW_SEL))
    .filter(el => cellCountOf(el) >= 2);
}

/** 行里没标出表头时,从容器别处捞表头:thead th → 任意 columnheader → 裸 th。 */
function standaloneHeaders(root: Element): string[] {
  const thead = root.querySelector('thead');
  if (thead) {
    const cells = thead.querySelectorAll(HEADER_CELL_SEL);
    if (cells.length > 0) return textsOf(cells);
  }
  const ch = root.querySelectorAll('[role="columnheader"]');
  if (ch.length > 0) return textsOf(ch);
  const th = root.querySelectorAll('th');
  if (th.length > 0) return textsOf(th);
  return [];
}

/** 从一个表容器(<table> / role=grid / div-grid)抽出结构化表格。锚语义/ARIA 结构优先,div class 兜底。 */
export function extractTable(root: Element): TableData {
  const allRows = collectRows(root);
  let headers: string[] = [];
  const dataRows: Element[] = [];
  for (const row of allRows) {
    if (isHeaderRow(row)) {
      if (headers.length === 0) headers = rowCells(row); // 首个表头行当列名,其余表头行跳过
    } else {
      dataRows.push(row);
    }
  }
  if (headers.length === 0) headers = standaloneHeaders(root); // 行内没标表头(如原生 thead 分离)
  const rows = dataRows.map(rowCells).filter(cells => cells.length > 0);
  return { headers, rows };
}

/** 读 0 行时给的结构诊断串(embed 进错误消息 → 走 replay/step-failed → 背景 log-buffer → get_recent_logs)。
 *  让下次失败不用 Carl 手抓 DOM 就能看真实结构。 */
export function summarizeContainer(el: Element): string {
  const desc = (e: Element): string => {
    const cls = e.getAttribute('class');
    return e.tagName.toLowerCase() + (cls ? '.' + cls.replace(/\s+/g, '.').slice(0, 50) : '');
  };
  const kids = Array.from(el.children).slice(0, 5).map(desc);
  const firstChild = el.firstElementChild;
  const grand = firstChild ? Array.from(firstChild.children).slice(0, 5).map(desc) : [];
  return `诊断|标记容器=${desc(el)} 直接子×${el.children.length}=[${kids.join(', ')}] 首子的子×${firstChild?.children.length ?? 0}=[${grand.join(', ')}]`;
}

/** 翻页去重累加:按【整行文本联合】做 key,已见过的行跳过。
 *  经典页码翻页(点下一页 → 重渲染 → 再读)用它把多页拼成一张、去掉重叠/重复行。 */
export function dedupeAppend(acc: string[][], incoming: string[][]): string[][] {
  const seen = new Set(acc.map(rowKey));
  const out = acc.slice();
  for (const row of incoming) {
    const k = rowKey(row);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(row);
  }
  return out;
}

function rowKey(row: string[]): string {
  return row.join('');
}

/** 在 scope 内找「下一页」可点控件(文本含 下一页/下页/Next,可见且未禁用)。
 *  未找到 → null(无翻页)。禁用判定:disabled 属性 / aria-disabled / class 含 disabled。 */
export function findNextPageControl(scope: ParentNode): Element | null {
  const cands = scope.querySelectorAll('a, button, li, span, [role="button"]');
  for (const el of Array.from(cands)) {
    const t = cellText(el);
    if (!/^(下一?页|next\s*page?|next|›|»)$/i.test(t)) continue;
    if (isDisabled(el)) continue;
    return el;
  }
  return null;
}

function isDisabled(el: Element): boolean {
  if (el.hasAttribute('disabled')) return true;
  const aria = el.getAttribute('aria-disabled');
  if (aria === 'true') return true;
  const cls = el.getAttribute('class') ?? '';
  if (/(^|[\s_-])disabled(\b|[\s_-])/i.test(cls)) return true;
  return false;
}

/** 结构化表 → CSV(RFC4180 转义:含 , " 换行的字段加引号、内部引号翻倍)。
 *  无表头时补「列1..列N」(N = 最宽行的列数)。 */
export function rowsToCsv(table: TableData): string {
  const width = Math.max(
    table.headers.length,
    ...table.rows.map(r => r.length),
    0,
  );
  const headers = table.headers.length > 0
    ? table.headers
    : Array.from({ length: width }, (_, i) => `列${i + 1}`);
  const lines: string[] = [headers.map(csvEscape).join(',')];
  for (const row of table.rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  return lines.join('\r\n');
}

function csvEscape(field: string): string {
  if (/[",\r\n]/.test(field)) {
    return '"' + field.replace(/"/g, '""') + '"';
  }
  return field;
}
