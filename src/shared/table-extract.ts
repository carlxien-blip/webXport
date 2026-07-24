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

/** 找表头单元格:优先 thead 内的 th/columnheader;否则全表任意 columnheader;
 *  再否则 thead 第一行的单元格。返回列名数组(可能为空)。 */
function extractHeaders(root: Element): string[] {
  const thead = root.querySelector('thead');
  if (thead) {
    const cells = thead.querySelectorAll(HEADER_CELL_SEL);
    if (cells.length > 0) return Array.from(cells, cellText);
    // thead 里没有 th(有些站用 td 当表头)→ 取 thead 第一行所有单元格
    const firstRow = thead.querySelector('tr, [role="row"]');
    if (firstRow) return Array.from(firstRow.querySelectorAll('th, td, [role="columnheader"], [role="cell"], [role="gridcell"]'), cellText);
  }
  const colHeaders = root.querySelectorAll('[role="columnheader"]');
  if (colHeaders.length > 0) return Array.from(colHeaders, cellText);
  const bareTh = root.querySelectorAll('th');
  if (bareTh.length > 0) return Array.from(bareTh, cellText);
  return [];
}

/** 是否是表头行(全是 th/columnheader、无数据单元格)——从数据行里剔掉它。 */
function isHeaderRow(row: Element): boolean {
  const hasData = row.querySelector(DATA_CELL_SEL) !== null;
  const hasHeader = row.querySelector(HEADER_CELL_SEL) !== null;
  return hasHeader && !hasData;
}

/** 找数据行:优先 tbody tr;否则 role=row;否则裸 tr。剔掉表头行。 */
function extractRowElements(root: Element): Element[] {
  const tbody = root.querySelector('tbody');
  if (tbody) {
    return Array.from(tbody.querySelectorAll('tr, [role="row"]')).filter(r => !isHeaderRow(r));
  }
  const ariaRows = root.querySelectorAll('[role="row"]');
  if (ariaRows.length > 0) return Array.from(ariaRows).filter(r => !isHeaderRow(r));
  const trs = root.querySelectorAll('tr');
  return Array.from(trs).filter(r => !isHeaderRow(r));
}

/** 读一行的各单元格文本。取 td/gridcell/cell;若一个都没有(纯 th 之类),退回该行直接子元素。 */
function extractRowCells(row: Element): string[] {
  const cells = row.querySelectorAll(DATA_CELL_SEL);
  if (cells.length > 0) return Array.from(cells, cellText);
  // 没有标准数据单元格 → 退回直接子元素当格(宽容)
  return Array.from(row.children, cellText);
}

/** 从一个表容器(<table> / role=grid / 或包着表的 div)抽出结构化表格。 */
export function extractTable(root: Element): TableData {
  const headers = extractHeaders(root);
  const rowEls = extractRowElements(root);
  const rows = rowEls.map(extractRowCells).filter(cells => cells.length > 0);
  return { headers, rows };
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
