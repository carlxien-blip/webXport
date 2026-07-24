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

/** 从【单个】容器抽表:锚语义/ARIA 结构优先,div class 兜底。不爬升。 */
function extractFromContainer(root: Element): TableData {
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

/** 往上找「表 wrapper」:antd 固定列表格把数据行放在【兄弟 table】里,标记命中的可能是
 *  空壳 `table.ant-table-fixed`(colgroup+thead、tbody 空)。优先最近的 `.ant-table` 外层;
 *  非 antd 则往上 ≤3 层找「内部有多个 table/grid/行」的容器。找不到 → null。 */
function findTableWrapper(el: Element): Element | null {
  let p: Element | null = el.parentElement;
  while (p) {
    if (/(^|\s)ant-table(\s|$)/.test(p.getAttribute('class') ?? '')) return p;
    p = p.parentElement;
  }
  p = el.parentElement;
  for (let i = 0; i < 3 && p; i++) {
    if (p.querySelectorAll('table, [role="grid"]').length > 1) return p;
    p = p.parentElement;
  }
  return null;
}

/** 一张表的「好用度」评分:数据行数为主、列宽为辅——固定列子表行数够但列少,靠列宽让位给全列表。 */
function tableScore(t: TableData): number {
  const width = t.rows.length > 0 ? Math.max(...t.rows.map(r => r.length)) : 0;
  return t.rows.length * 1000 + width;
}

/** 从一个表容器抽结构化表格。标记命中空壳/固定列子表时自动爬升到 wrapper、挑数据行最多+列最全的那个。
 *  表头:所选表自身没有(antd body 表 thead 可能 hidden)→ 从 wrapper 内任意 thead/columnheader 补。 */
export function extractTable(root: Element): TableData {
  const direct = extractFromContainer(root);
  if (direct.rows.length > 0) return direct;

  // 0 行 → 可能标到 antd 空壳/固定列子表:爬升到 wrapper,在其内挑最优子表。
  const wrapper = findTableWrapper(root);
  if (!wrapper) return direct;
  const candidates: Element[] = [wrapper, ...Array.from(wrapper.querySelectorAll('table, [role="grid"]'))];
  let best = direct;
  for (const c of candidates) {
    if (c === root) continue;
    const t = extractFromContainer(c);
    if (tableScore(t) > tableScore(best)) best = t;
  }
  if (best.rows.length > 0 && best.headers.length === 0) {
    best = { headers: standaloneHeaders(wrapper), rows: best.rows };
  }
  return best;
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

const NEXT_TEXT_RE = /^(下一?页|next\s*page?|next|›|»|→)$/i;
const PREV_RE = /上一?页|prev|‹|«|←/i;

/** 是不是标签页/面包屑/菜单导航(不是分页)——sycm 的 `ant-tabs-tab-next`(标签切换箭头)
 *  被旧逻辑误当下一页(2026-07-24 栽点),显式排除。 */
function isTabsOrNav(el: Element): boolean {
  if (/tabs?[-_]|breadcrumb|menu-|steps?-/i.test(el.getAttribute('class') ?? '')) return true;
  return el.closest('[class*="tabs" i], [class*="breadcrumb" i], [class*="ant-menu" i]') !== null;
}

/** 是不是「分页容器」(不是单个分页项/next/prev,不是 tabs)。 */
function isPagerContainer(el: Element): boolean {
  const cls = el.getAttribute('class') ?? '';
  const looksPager = /paginat|pager/i.test(cls) || el.getAttribute('role') === 'navigation' || el.tagName === 'NAV';
  if (!looksPager || isTabsOrNav(el)) return false;
  if (/paginat(ion)?[-_](item|next|prev|jump|options|total|link)|pager[-_](item|next|prev)/i.test(cls)) return false; // 是"项"不是容器
  return true;
}

/** 禁用(含祖先 ≤3 层):元素或其 li/pagination 项带 disabled / aria-disabled / .ant-pagination-disabled。
 *  antd 禁用态挂在 li 上、可点的 a 在里面不带禁用类,所以要往上看。 */
function isPagerDisabled(el: Element): boolean {
  let cur: Element | null = el;
  for (let i = 0; i < 3 && cur; i++) {
    if (cur.hasAttribute('disabled')) return true;
    if (cur.getAttribute('aria-disabled') === 'true') return true;
    if (/(^|[\s_-])disabled(\b|[\s_-])|ant-pagination-disabled/i.test(cur.getAttribute('class') ?? '')) return true;
    cur = cur.parentElement;
  }
  return false;
}

/** 找「下一页」可点控件——精准锚 Ant Design 分页(`.ant-pagination`),别再误抓标签页切换箭头
 *  (sycm 的 `ant-tabs-tab-next` 栽点)。scope 既可是 document(真实重放)也可是分页容器本身(单测)。
 *  ① antd:`.ant-pagination-next`(未禁用,禁用态看祖先)→ 取其可点子元素(a/button)或本身;
 *  ② 通用:候选必须【在分页容器内】,排除 tabs/面包屑/分页项;文本=下一页/下页/Next/符号 或 aria/class 含 next;
 *     排除「上一页/prev」+ 禁用(含祖先)。找不到 → null。 */
export function findNextPageControl(scope: ParentNode): Element | null {
  const scopeEl = scope instanceof Element ? scope : null;
  // ① antd 分页(sycm 用这个):.ant-pagination-next 未禁用,取可点子元素。含 scope 自身。
  const antNexts: Element[] = [];
  if (scopeEl?.matches?.('.ant-pagination-next')) antNexts.push(scopeEl);
  antNexts.push(...Array.from(scope.querySelectorAll('.ant-pagination-next')));
  for (const li of antNexts) {
    if (isPagerDisabled(li) || isTabsOrNav(li)) continue;
    return (li.querySelector('a, button') as Element | null) ?? li;
  }
  // ② 通用:收集分页容器(含 scope 自身),在其内找 next。
  const containers: Element[] = [];
  if (scopeEl && isPagerContainer(scopeEl)) containers.push(scopeEl);
  for (const p of Array.from(scope.querySelectorAll('.ant-pagination, nav[role="navigation"], [class*="paginat" i], [class*="pager" i]'))) {
    if (isPagerContainer(p)) containers.push(p);
  }
  const seen = new Set<Element>();
  for (const pager of containers) {
    if (seen.has(pager)) continue;
    seen.add(pager);
    for (const el of Array.from(pager.querySelectorAll('a, button, li, span, [role="button"]'))) {
      if (isPagerDisabled(el) || isTabsOrNav(el)) continue;
      const t = cellText(el);
      const aria = el.getAttribute('aria-label') ?? '';
      const cls = el.getAttribute('class') ?? '';
      if (PREV_RE.test(t) || /prev/i.test(cls) || PREV_RE.test(aria)) continue; // 别把「上一页」当下一页
      const looksNext = NEXT_TEXT_RE.test(t) || /下一页|next\s*page/i.test(aria)
        || (/(^|[\s_-])next($|[\s_-])/i.test(cls) && t.length < 12);
      if (looksNext) return el;
    }
  }
  return null;
}

/** 页面上数据行的「行标识签名」——antd 表每行带 `data-row-key="商品ID"`,是完美的翻页判定+去重键。
 *  取 el 内所有 data-row-key 排序拼接;无则返回 ''(调用方退回按整页文本比较)。 */
export function rowKeySignature(el: Element): string {
  const keys = Array.from(el.querySelectorAll('[data-row-key]'))
    .map(r => r.getAttribute('data-row-key') || '')
    .filter(Boolean);
  return keys.length ? keys.slice().sort().join(',') : '';
}

/** 诊断:选中的下一页控件 + 分页容器里的候选(文本/class/disabled),帮定位翻页为什么没触发。
 *  返回紧凑串数组,dump 进背景日志(get_recent_logs 可捞)。 */
export function debugNextPageCandidates(scope: ParentNode, max = 8): string[] {
  const out: string[] = [];
  const picked = findNextPageControl(scope);
  out.push(picked
    ? `✅选中下一页: ${picked.tagName.toLowerCase()} cls="${(picked.getAttribute('class') ?? '').slice(0, 40)}"`
    : '❌没找到下一页');
  // 分页容器里的候选(真正该看的)+ 干扰项(tabs-next 之类),各列几个。
  for (const pager of Array.from(scope.querySelectorAll('.ant-pagination, [class*="pagination" i]')).slice(0, 2)) {
    for (const el of Array.from(pager.querySelectorAll('a, button, li, span, [class*="next" i], [class*="prev" i]')).slice(0, max)) {
      const t = cellText(el), cls = el.getAttribute('class') ?? '';
      if (!(/页|next|prev|›|»|‹|«/i.test(t) || /next|prev/i.test(cls))) continue;
      out.push(`  pager: ${el.tagName.toLowerCase()} txt="${t.slice(0, 12)}" cls="${cls.slice(0, 40)}" disabled=${isDisabled(el)}`);
    }
  }
  for (const el of Array.from(scope.querySelectorAll('[class*="tabs" i][class*="next" i], .ant-tabs-tab-next')).slice(0, 2)) {
    out.push(`  (干扰·非分页) ${el.tagName.toLowerCase()} cls="${(el.getAttribute('class') ?? '').slice(0, 40)}"`);
  }
  return out;
}

/** 诊断:标记容器里第一条数据行的 outerHTML(截断),让人看清 sycm 真实 名-ID/数值-环比 的嵌套。 */
export function firstDataRowHtml(root: Element, maxLen = 1600): string {
  for (const row of collectRows(root)) {
    if (!isHeaderRow(row)) return (row.outerHTML || '').slice(0, maxLen);
  }
  return '(无数据行)';
}

/** 诊断:0 行时报「爬升到哪个 wrapper、找到几个候选表、各多少行、最大多少行」,帮继续定位。 */
export function describeTableSearch(root: Element): string {
  const wrapper = findTableWrapper(root);
  const scope = wrapper ?? root;
  const tables = Array.from(scope.querySelectorAll('table, [role="grid"]'));
  const per = tables.map(t => `${t.tagName.toLowerCase()}.${(t.getAttribute('class') ?? '').replace(/\s+/g, '.').slice(0, 24)}(${extractFromContainer(t).rows.length}行)`);
  const maxRows = tables.reduce((m, t) => Math.max(m, extractFromContainer(t).rows.length), 0);
  const wrapCls = wrapper ? (wrapper.getAttribute('class') ?? '').slice(0, 40) : '(未找到 wrapper)';
  return `爬升到=${wrapCls} | ${tables.length}候选表[${per.join(', ')}] | 最大${maxRows}行`;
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

// ─────────────────────────────────────────────────────────────────────
// 🆕 默认路径(2026-07-24 架构掉头):抓标记区域的【渲染文本 innerText】+ 引导头 →
// 返给调用的 AI agent 自己解析,插件不硬解析。innerText=可见渲染文本,不依赖 DOM 行结构 →
// 天然绕开 antd 空壳表/多表骨架那个反复栽的坑(空壳 innerText 为空、真数据行 innerText 在)。
// 下面 extractTable / cleanTable 等【结构化解析】保留作可选"结构化CSV"模式,不接默认路径。
// ─────────────────────────────────────────────────────────────────────

/** 「数据行富度」信号(通用,不写死 sycm 的 ID:数字):容器里长得像数据行的数量——
 *  重复的 `tr`/`[class*="row"]` 且 ≥2 格 计 1;`ID:数字` 每个额外加权。对任意站的"标到
 *  空壳/装饰元素"都能拿它兜到真数据区。 */
function dataRichness(el: Element): number {
  let rowScore = 0;
  for (const r of Array.from(el.querySelectorAll('tr, [class*="row" i]'))) {
    const cells = r.querySelectorAll('td, th, [role="gridcell"], [role="cell"], [class*="cell" i], [class*="col" i]').length
      || r.children.length;
    if (cells >= 2) rowScore++;
  }
  const idBonus = (el.textContent ?? '').match(/ID[:：]\s*\d{4,}/g)?.length ?? 0;
  return rowScore + idBonus * 2;
}

const MIN_RICH = 2;

/** 在候选池里挑数据行富度最高的容器,并列偏向离 marked 近的(含/被含 marked)。 */
function pickMaxRichness(pool: Element[], marked: Element): Element {
  let winner = marked, winScore = -1;
  for (const c of pool) {
    const near = (c === marked || c.contains(marked) || marked.contains(c)) ? 0.5 : 0;
    const total = dataRichness(c) + near;
    if (total > winScore) { winScore = total; winner = c; }
  }
  return winner;
}

/** 挑「渲染文本最富」的容器。
 *  🔴 antd 页:【始终】在全页 .ant-table 里挑数据行富度最高的,**绝不因标记元素富度非零就短路**
 *     ——live 栽点:空壳表富度=1(一个表头样式行)被误当"有数据"、短路只读到表头(2026-07-24 修)。
 *     这就是 Carl 验证过的 console 思路:querySelectorAll('.ant-table') 挑数据最多的(空壳 1 vs 真数据 16)。
 *  非 antd 页:标记元素自身够富(≥2 数据行)→ 直接读(普通表不回归);否则就近爬 + 泛表容器兜底挑最富。 */
export function pickRichestTextContainer(marked: Element): Element {
  const doc = marked.ownerDocument;
  const antTables = doc ? Array.from(doc.querySelectorAll('.ant-table')) : [];
  if (antTables.length > 0) {
    return pickMaxRichness([marked, ...antTables], marked);
  }
  if (dataRichness(marked) >= MIN_RICH) return marked; // 普通表:标到就是最富,不回归
  const pool: Element[] = [marked];
  let a: Element | null = marked.parentElement;
  for (let i = 0; i < 6 && a; i++) { pool.push(a); a = a.parentElement; }
  if (doc) for (const e of Array.from(doc.querySelectorAll('[class*="table" i], [class*="content" i]'))) pool.push(e);
  return pickMaxRichness(pool, marked);
}

/** 诊断:选区从哪来 + 富度(全页 fallback 触发时看得见),进成功结果 → 背景 log → get_recent_logs。 */
export function describeTablePick(marked: Element): string {
  const picked = pickRichestTextContainer(marked);
  const kind = picked === marked ? '标记元素自身'
    : picked.contains(marked) ? '就近爬到的祖先'
      : '全页扫选中(标记元素稀疏)';
  const cls = (picked.getAttribute('class') || picked.tagName.toLowerCase()).slice(0, 40);
  return `选区=${kind}[${cls}] 数据行富度=${dataRichness(picked)}`;
}

/** 引导头:喂给调用的 agent,让它"做好心理准备"把下面的半结构化渲染文本解析成结构化数据。 */
export function buildGuideHeader(title: string): string {
  return `【${title}】表格原始文本(半结构化渲染文本)。请解析为结构化数据:识别表头、逐行商品(商品名+ID)、各指标的数值与环比(如 645.26 / -2.03%,"-"=无对比),忽略"流销词趋/趋势详情关注/运营策略/智能诊断建议/创建测图任务"等操作按钮噪音。`;
}

/** 组装最终产物:引导头(+ 可选截断警告,紧跟引导头显眼处)+ 各页渲染文本
 *  (多页时页间插 `--- 第N页 ---` 分隔)。 */
export function assembleRegionOutput(title: string, pageTexts: string[], truncationWarning?: string): string {
  const head = buildGuideHeader(title) + (truncationWarning ? '\n' + truncationWarning : '');
  const pages = pageTexts.filter(t => t != null);
  if (pages.length <= 1) return head + '\n\n' + (pages[0] ?? '');
  const body = pages.map((t, i) => `--- 第${i + 1}页 ---\n${t}`).join('\n\n');
  return head + '\n\n' + body;
}

/** 有效翻页上限:地板 50——即使脚本 baked 了更小的值(如老脚本 maxPages=20),也至少翻到 50 页,
 *  这样存量脚本不重录也能抓更全(2026-07-24 防截断)。baked 更大则用 baked。 */
export function effectiveMaxPages(baked?: number): number {
  return Math.max(baked ?? 50, 50);
}

/** 达上限被截断时的警告(放引导头附近显眼处)——让无人值守的 AI 调用方一眼知道没抓全、别把半份当全份。 */
export function truncationWarningLine(maxPages: number): string {
  return `⚠️ 已达最大抓取页数 ${maxPages}，可能还有更多数据未抓取——本次数据可能不完整。`;
}

// ─────────────────────────────────────────────────────────────────────
// 数据清洗(2026-07-24,拿 sycm 商品排行真实 CSV 当证据修毛边)。
// 原则:检测到该形态才拆,别无脑改所有站(保通用性)。全纯函数、fixture 可测。
//   ① 名-ID 粘一格 → 拆「商品名 / 商品ID」两列(仅当该列多数含 ID:数字)。
//   ② 数值粘环比 → 拆「值 / 环比」两列(仅当该列多数匹配 <数值><±pct>%)。
//   ③ 整列全空 → 丢。
//   ④ 非数据行(不含 ID:数字 的行,如尾部按钮/诊断建议块)→ 丢(仅当整表是 ID 形态)。
// ─────────────────────────────────────────────────────────────────────

/** 「ID:数字」——阿里系商品行都带商品ID,用它认名-ID 列 + 认真数据行。 */
const ID_RE = /ID[:：]\s*(\d+)/;
/** 名在前、ID 在后:抓 ID 前的商品名 + ID 数字,ID 之后的 UI 噪声(较昨日同时段/流销词…)丢掉。 */
const NAME_ID_RE = /^([\s\S]*?)ID[:：]\s*(\d+)/;
/** 「数值 + 环比」粘一起。真数据两种额外形态(2026-07-24 协调者拿真串验出):
 *    518.46-21.28% → 值 518.46 + 环比 -21.28%(金额)
 *    0.00-100.00%  → 值 0.00   + 环比 -100.00%
 *    2.12%-33.12%  → 值 2.12%(转化率:值本身是百分比)+ 环比 -33.12%
 *    2.91%-        → 值 2.91%  + 环比「-」(无对比数据 → 输出空)
 *    143.47-       → 值 143.47 + 环比「-」(无对比 → 空)
 *  值组:数字(可带千分位/小数)+ 可选 %;环比组【必需】= 带符号百分比 或 单个「-」。
 *  环比必需 = 保「检测到形态才拆」网关:纯数字列(无尾随环比)不会被误判可拆(保通用性)。 */
const VALUE_RATIO_RE = /^([\d,]+(?:\.\d+)?%?)\s*([+-]\d+(?:\.\d+)?%|-)$/;

function isMostly(col: string[], pred: (s: string) => boolean, frac = 0.5): boolean {
  const nonEmpty = col.filter(s => s.trim() !== '');
  if (nonEmpty.length === 0) return false;
  return nonEmpty.filter(pred).length / nonEmpty.length >= frac;
}

function padRow(r: string[], width: number): string[] {
  const c = r.slice();
  while (c.length < width) c.push('');
  return c;
}

/** 清洗结构化表 → 更干净的结构化表。检测到 sycm 形态才做对应拆分,否则(如普通表)基本原样。 */
export function cleanTable(table: TableData): TableData {
  const width = Math.max(table.headers.length, ...table.rows.map(r => r.length), 0);
  if (width === 0) return table;
  const rows = table.rows.map(r => padRow(r, width));
  const headers = padRow(table.headers, width);

  // 整表是否 ID 形态(有一列多数含 ID:数字)——决定要不要按 ID 过滤非数据行 + 拆名/ID。
  const idShaped = rows.length > 0 && Array.from({ length: width }, (_, i) => rows.map(r => r[i]))
    .some(col => isMostly(col, c => ID_RE.test(c)));

  // ④ 非数据行过滤:ID 形态下,丢掉整行都不含 ID 的(尾部按钮/诊断建议块)。
  const bodyRows = idShaped ? rows.filter(r => r.some(c => ID_RE.test(c))) : rows;

  const outHeaders: string[] = [];
  const outCols: string[][] = [];
  for (let i = 0; i < width; i++) {
    const col = bodyRows.map(r => r[i] ?? '');
    // ③ 整列全空 → 丢
    if (col.every(c => c.trim() === '')) continue;
    // ① 名-ID 列 → 拆两列
    if (idShaped && isMostly(col, c => ID_RE.test(c))) {
      const names: string[] = [], ids: string[] = [];
      for (const c of col) {
        const m = c.match(NAME_ID_RE);
        if (m) { names.push(m[1].trim()); ids.push(m[2]); }
        else { names.push(c.trim()); ids.push(''); }
      }
      outHeaders.push('商品名'); outCols.push(names);
      outHeaders.push('商品ID'); outCols.push(ids);
      continue;
    }
    // ② 数值-环比列 → 拆两列
    if (isMostly(col, c => VALUE_RATIO_RE.test(c))) {
      const vals: string[] = [], ratios: string[] = [];
      for (const c of col) {
        const m = c.match(VALUE_RATIO_RE);
        if (m) { vals.push(m[1]); ratios.push(m[2] === '-' ? '' : m[2]); } // 「-」=无对比 → 空
        else { vals.push(c); ratios.push(''); }
      }
      const h = headers[i]?.trim() || `列${i + 1}`;
      outHeaders.push(h); outCols.push(vals);
      outHeaders.push(h + '环比'); outCols.push(ratios);
      continue;
    }
    // 普通列 → 原样
    outHeaders.push(headers[i]?.trim() || `列${i + 1}`);
    outCols.push(col);
  }

  const outRows = bodyRows.map((_, r) => outCols.map(col => col[r]));
  return { headers: outHeaders, rows: outRows };
}
