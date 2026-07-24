// @vitest-environment jsdom
//
// DOM 表格读取核心单测(固定 DOM fixture,不碰任何真实站点/主账号)。
// 覆盖协调者要求:行×格提取、表头映射、经典页码翻页去重、截断值原样保留、CSV 转义、下一页控件识别。

import { describe, it, expect } from 'vitest';
import {
  extractTable, rowsToCsv, dedupeAppend, findNextPageControl, cellText, cleanTable,
  pickRichestTextContainer, buildGuideHeader, assembleRegionOutput, rowKeySignature,
  effectiveMaxPages, truncationWarningLine,
} from '../src/shared/table-extract';

function frag(html: string): Element {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.firstElementChild as Element;
}

describe('extractTable — 原生 <table>', () => {
  const table = frag(`
    <table>
      <thead><tr><th>商品</th><th>支付金额</th><th>转化率</th></tr></thead>
      <tbody>
        <tr><td>连衣裙A</td><td>1,083.00</td><td>+96.20%</td></tr>
        <tr><td>卫衣B</td><td>2,540.50</td><td>-3.10%</td></tr>
      </tbody>
    </table>`);

  it('表头映射:thead th → 列名', () => {
    expect(extractTable(table).headers).toEqual(['商品', '支付金额', '转化率']);
  });

  it('行×格提取:tbody tr × td → 单元格文本', () => {
    expect(extractTable(table).rows).toEqual([
      ['连衣裙A', '1,083.00', '+96.20%'],
      ['卫衣B', '2,540.50', '-3.10%'],
    ]);
  });

  it('表头行不混进数据行', () => {
    expect(extractTable(table).rows).toHaveLength(2);
  });
});

describe('extractTable — ARIA grid(role=grid/row/columnheader/gridcell)', () => {
  const grid = frag(`
    <div role="grid">
      <div role="row"><span role="columnheader">商品</span><span role="columnheader">花费</span></div>
      <div role="row"><span role="gridcell">裙子</span><span role="gridcell">88.00</span></div>
      <div role="row"><span role="gridcell">鞋</span><span role="gridcell">120.00</span></div>
    </div>`);

  it('ARIA 表头 + 数据行都能读', () => {
    const t = extractTable(grid);
    expect(t.headers).toEqual(['商品', '花费']);
    expect(t.rows).toEqual([['裙子', '88.00'], ['鞋', '120.00']]);
  });
});

describe('extractTable — div-grid(sycm 商品排行形态:无 <table>/role,行列全是带 class 的 div)', () => {
  // 2026-07-24 端到端栽点根因:MVP 只认标准结构 → sycm div-grid 读出 0 行。放宽后应能读。
  const grid = frag(`
    <div class="rank-table-container">
      <div class="rank-table-head-row">
        <div class="cell">商品</div><div class="cell">支付金额</div><div class="cell">转化率</div>
      </div>
      <div class="rank-data-row">
        <div class="cell">连衣裙A</div><div class="cell">1,083.00</div><div class="cell">+96.20%</div>
      </div>
      <div class="rank-data-row">
        <div class="cell">卫衣B</div><div class="cell">2,540.50</div><div class="cell">-3.10%</div>
      </div>
    </div>`);

  it('div class 行/格也能读', () => {
    expect(extractTable(grid).rows).toEqual([
      ['连衣裙A', '1,083.00', '+96.20%'],
      ['卫衣B', '2,540.50', '-3.10%'],
    ]);
  });

  it('div-grid 表头行(class 含 head)被识别为列名、不混进数据行', () => {
    const t = extractTable(grid);
    expect(t.headers).toEqual(['商品', '支付金额', '转化率']);
    expect(t.rows).toHaveLength(2);
  });

  it('class 含 "row" 但不是真行(如 arrow / <2 格)不会被误当数据行', () => {
    const g = frag(`
      <div class="grid">
        <div class="head-row"><div class="cell">A</div><div class="cell">B</div></div>
        <div class="data-row"><div class="cell">x</div><div class="cell">y</div></div>
        <span class="arrow-icon">↓</span>
      </div>`);
    expect(extractTable(g).rows).toEqual([['x', 'y']]);
  });
});

describe('🆕 默认路径:区域渲染文本 + 引导头(交 AI agent 解析,插件不硬解析)', () => {
  // Carl 主店 07-23 真实 innerText 节选(节选 1 行,结构同构 16 行)。
  const realText = [
    '商品 支付金额 支付件数 支付转化率 商品访客数 商品加购件数 操作',
    '香菜牛肉脆笋拌牛肉卤牛肉下酒菜微辣五香味网红追剧休闲解馋零食',
    'ID:1057623142007  较昨日同时段 流 销 词 趋',
    '645.26 -2.03% | 12 -7.69% | 2.57% -18.77% | 389 +23.10% | 34 -44.26%',
    '趋势详情关注 运营策略 智能诊断建议 去稳定增长 抢竞品流量 尖货促转推广 创建测图任务',
  ].join('\n');

  it('引导头拼在最前,喂给 agent 进解析模式', () => {
    const out = assembleRegionOutput('商品排行', [realText]);
    expect(out.startsWith(buildGuideHeader('商品排行'))).toBe(true);
    expect(out).toContain('请解析为结构化数据');
    expect(out).toContain('"-"=无对比');
    expect(out).toContain('【商品排行】');
  });

  it('区域文本完整保留(商品名/ID/数值/环比全在,不丢不改)', () => {
    const out = assembleRegionOutput('商品排行', [realText]);
    expect(out).toContain('ID:1057623142007');
    expect(out).toContain('645.26 -2.03%');
    expect(out).toContain('2.57% -18.77%');   // 转化率是百分比值 + 环比,原样留给 agent
    expect(out).toContain('香菜牛肉脆笋拌牛肉卤牛肉下酒菜');
  });

  it('多页:页间插 --- 第N页 --- 分隔', () => {
    const out = assembleRegionOutput('t', ['第一页文本', '第二页文本']);
    expect(out).toContain('--- 第1页 ---');
    expect(out).toContain('--- 第2页 ---');
    expect(out).toContain('第一页文本');
    expect(out).toContain('第二页文本');
  });

  it('单页不加页分隔', () => {
    expect(assembleRegionOutput('t', ['only'])).not.toContain('--- 第');
  });

  it('🔴 达上限截断:传警告 → ⚠️ 警告行紧跟引导头(在数据之前)', () => {
    const out = assembleRegionOutput('商品排行', ['p1', 'p2'], truncationWarningLine(50));
    expect(out).toContain('⚠️ 已达最大抓取页数 50');
    expect(out).toContain('可能还有更多数据未抓取');
    // 警告在引导头之后、数据之前
    const wIdx = out.indexOf('⚠️'), headIdx = out.indexOf('【商品排行】'), pIdx = out.indexOf('p1');
    expect(headIdx).toBeLessThan(wIdx);
    expect(wIdx).toBeLessThan(pIdx);
  });

  it('🔴 正常到底(下一页禁用/没有):不传警告 → 输出无 ⚠️(别误报)', () => {
    // Carl 的 20 商品 2 页正是这种——翻完真到底,不该出警告。
    expect(assembleRegionOutput('商品排行', ['p1', 'p2'])).not.toContain('⚠️');
  });
});

describe('effectiveMaxPages — 地板 50(老脚本 baked=20 不重录也翻到 50)', () => {
  it('undefined → 50', () => { expect(effectiveMaxPages(undefined)).toBe(50); });
  it('🔴 baked=20(Carl 老脚本)→ 50(地板生效)', () => { expect(effectiveMaxPages(20)).toBe(50); });
  it('baked 更大 → 用 baked', () => { expect(effectiveMaxPages(100)).toBe(100); });
});

describe('pickRichestTextContainer — 空壳/稀疏时爬到含数据文本的富容器', () => {
  it('标到 antd 空壳表(无 ID 文本)→ 爬到 .ant-table wrapper(含数据行文本)', () => {
    const antd = frag(`
      <div class="ant-table">
        <div class="ant-table-scroll"><table class="ant-table-fixed"><tbody></tbody></table></div>
        <div class="ant-table-body"><table><tbody>
          <tr><td>裙子ID:1001</td><td>x</td></tr>
          <tr><td>鞋ID:1002</td><td>y</td></tr>
        </tbody></table></div>
      </div>`);
    const shell = antd.querySelector('table.ant-table-fixed')!;
    const picked = pickRichestTextContainer(shell);
    expect(picked.textContent).toContain('ID:1001');
    expect(picked.textContent).toContain('ID:1002');
  });

  it('🔴 标记区已含足够数据→ 原样返回,不误爬(普通表不回归)', () => {
    const box = frag('<table><tbody><tr><td>甲</td><td>1</td></tr><tr><td>乙</td><td>2</td></tr></tbody></table>');
    expect(pickRichestTextContainer(box)).toBe(box);
  });

  it('🔴🔴 标到空壳 .ant-table wrapper(富度=1,含一个表头样式行) → 全页挑到真数据那个(16 行),不短路', () => {
    // Live 栽点复现:空壳 wrapper 富度=1(非 0,含一个表头行)——旧逻辑当它"有数据"短路只读表头。
    // 新逻辑:antd 页始终全页挑最富 .ant-table,空壳(1) vs 真数据(16)→ 挑 16 那个。
    const dataRows = Array.from({ length: 16 }, (_, i) =>
      `<tr><td>商品${i}ID:${1000 + i}</td><td>645.26 -2.03%</td></tr>`).join('');
    const page = frag(`
      <div id="page">
        <div class="ant-table ant-table-em">
          <table class="ant-table-fixed">
            <thead><tr><th>商品</th><th>金额</th></tr></thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="ant-table ant-table-real">
          <table><thead><tr><th>商品</th><th>金额</th></tr></thead>
          <tbody>${dataRows}</tbody></table>
        </div>
      </div>`);
    document.body.appendChild(page); // ownerDocument 全页扫需要挂进 document
    const shellWrapper = page.querySelector('.ant-table-em')!; // ← 标到空壳 wrapper 本身(live 形态)
    const picked = pickRichestTextContainer(shellWrapper);
    expect(picked.className).toContain('ant-table-real'); // 不是短路选空壳
    expect(extractTable(picked).rows.length).toBe(16);
    document.body.removeChild(page);
  });
});

describe('extractTable — antd 固定列表格(标到空壳表也兜得住)', () => {
  // Live 栽点根因:sycm 商品排行是 antd <Table>,渲染多个 <table>;标记可能命中空壳
  // table.ant-table-fixed(colgroup+thead,tbody 空),真数据在兄弟 .ant-table-body 下那个。
  const antd = frag(`
    <div class="ant-table ant-table-scroll-position-left">
      <div class="ant-table-content">
        <div class="ant-table-scroll">
          <table class="ant-table-fixed">
            <colgroup><col><col></colgroup>
            <thead class="ant-table-thead"><tr><th>商品</th><th>支付金额</th></tr></thead>
            <tbody class="ant-table-tbody"></tbody>
          </table>
        </div>
        <div class="ant-table-body">
          <table>
            <thead class="ant-table-thead"><tr><th>商品</th><th>支付金额</th></tr></thead>
            <tbody class="ant-table-tbody">
              <tr><td>裙子ID:1</td><td>518.46-21.28%</td></tr>
              <tr><td>鞋ID:2</td><td>88+0.00%</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>`);

  it('标到空壳 table.ant-table-fixed(tbody 空)→ 爬升到 .ant-table 挑到有数据的兄弟表', () => {
    const shell = antd.querySelector('table.ant-table-fixed')!;
    // 直接读空壳 = 0 行,但 extractTable 会爬升到 wrapper 挑有数据的兄弟表
    const t = extractTable(shell);
    expect(t.headers).toEqual(['商品', '支付金额']);
    expect(t.rows).toEqual([['裙子ID:1', '518.46-21.28%'], ['鞋ID:2', '88+0.00%']]);
  });

  it('标到 .ant-table wrapper 本身也正确读到数据行', () => {
    const t = extractTable(antd);
    expect(t.rows).toEqual([['裙子ID:1', '518.46-21.28%'], ['鞋ID:2', '88+0.00%']]);
  });

  it('🔴 不回归:普通单表 rows>0 时不触发爬升(直接读)', () => {
    const plain = frag(`
      <table><thead><tr><th>A</th><th>B</th></tr></thead>
      <tbody><tr><td>x</td><td>1</td></tr></tbody></table>`);
    expect(extractTable(plain).rows).toEqual([['x', '1']]);
  });
});

describe('截断值原样保留(MVP 已知局限:不去 tooltip 捞完整值)', () => {
  const table = frag(`
    <table>
      <thead><tr><th>标题</th><th>数值</th></tr></thead>
      <tbody>
        <tr><td>这是一个很长很长的商品标题会被截…</td><td>999.00</td></tr>
      </tbody>
    </table>`);
  it('单元格里的 … 截断原样 dump,不丢不补', () => {
    expect(extractTable(table).rows[0][0]).toBe('这是一个很长很长的商品标题会被截…');
  });
  it('cellText 折叠空白但保留可见内容', () => {
    const td = document.createElement('td');
    td.textContent = '  1,083.00\n  ';
    expect(cellText(td)).toBe('1,083.00');
  });
});

describe('dedupeAppend — 经典页码翻页去重', () => {
  it('第二页与第一页重叠的行被去掉,新行保留', () => {
    const page1 = [['A', '1'], ['B', '2']];
    const page2 = [['B', '2'], ['C', '3']]; // B 行重叠
    const merged = dedupeAppend(page1, page2);
    expect(merged).toEqual([['A', '1'], ['B', '2'], ['C', '3']]);
  });
  it('完全不重叠时全部拼上', () => {
    expect(dedupeAppend([['A', '1']], [['C', '3'], ['D', '4']]))
      .toEqual([['A', '1'], ['C', '3'], ['D', '4']]);
  });
});

describe('findNextPageControl', () => {
  it('识别可点的「下一页」', () => {
    const pager = frag('<div class="pager"><a>上一页</a><a>1</a><a>2</a><a>下一页</a></div>');
    expect(cellText(findNextPageControl(pager)!)).toBe('下一页');
  });
  it('禁用的「下一页」(class 含 disabled)→ null,不再翻', () => {
    const pager = frag('<div class="pager"><a>1</a><a>2</a><a class="btn disabled">下一页</a></div>');
    expect(findNextPageControl(pager)).toBeNull();
  });
  it('aria-disabled 的下一页 → null', () => {
    const pager = frag('<div><button aria-disabled="true">下一页</button></div>');
    expect(findNextPageControl(pager)).toBeNull();
  });
});

describe('cleanTable — sycm 商品排行真实毛边清洗(检测到形态才拆,保通用性)', () => {
  // 贴近真实 sycm 输出:名+ID+UI噪音粘一格、数值+环比粘一格、空列、尾部按钮行。
  const raw = {
    headers: ['商品', '', '支付金额', '曝光'],
    rows: [
      ['香菜牛肉下酒菜零食ID:1057623142007较昨日同时段流销词', '', '518.46-21.28%', '10-23.08%'],
      ['卫衣BID:2003较昨日同时段流销词', '', '2540.50+5.20%', '88+0.00%'],
      ['趋势详情关注运营策略智能诊断建议激活动销', '', '', ''], // 非数据行(无 ID)
    ],
  };

  it('① 名-ID 拆两列(丢 ID 后的 UI 噪音)', () => {
    const t = cleanTable(raw);
    const nameCol = t.headers.indexOf('商品名');
    const idCol = t.headers.indexOf('商品ID');
    expect(nameCol).toBeGreaterThanOrEqual(0);
    expect(idCol).toBeGreaterThanOrEqual(0);
    expect(t.rows[0][nameCol]).toBe('香菜牛肉下酒菜零食');
    expect(t.rows[0][idCol]).toBe('1057623142007');
    expect(t.rows[1][idCol]).toBe('2003');
  });

  it('② 数值-环比拆两列(518.46 / -21.28%,10 / -23.08%)', () => {
    const t = cleanTable(raw);
    const v = t.headers.indexOf('支付金额');
    const vr = t.headers.indexOf('支付金额环比');
    expect(t.rows[0][v]).toBe('518.46');
    expect(t.rows[0][vr]).toBe('-21.28%');
    const e = t.headers.indexOf('曝光');
    const er = t.headers.indexOf('曝光环比');
    expect(t.rows[0][e]).toBe('10');
    expect(t.rows[0][er]).toBe('-23.08%');
  });

  // 协调者拿真实捕获串独立验出的两种漏形态:百分比值 + 「-」环比。用真串当 fixture。
  it('②b 值本身是百分比(转化率列 2.12%-33.12%)→ 值 2.12% + 环比 -33.12%', () => {
    const t = cleanTable({
      headers: ['商品', '支付转化率'],
      rows: [
        ['甲ID:1', '2.12%-33.12%'],
        ['乙ID:2', '2.91%-'],   // 环比「-」= 无对比
      ],
    });
    const v = t.headers.indexOf('支付转化率');
    const vr = t.headers.indexOf('支付转化率环比');
    expect(v).toBeGreaterThanOrEqual(0);
    expect(vr).toBeGreaterThanOrEqual(0);
    expect(t.rows[0][v]).toBe('2.12%');
    expect(t.rows[0][vr]).toBe('-33.12%');
    expect(t.rows[1][v]).toBe('2.91%');
    expect(t.rows[1][vr]).toBe(''); // 「-」→ 空
  });

  it('②c 环比「-」(无对比):143.47- → 值 143.47 + 环比空', () => {
    const t = cleanTable({
      headers: ['商品', '客单价'],
      rows: [['甲ID:1', '143.47-'], ['乙ID:2', '99.00+5.00%']],
    });
    const v = t.headers.indexOf('客单价');
    const vr = t.headers.indexOf('客单价环比');
    expect(t.rows[0][v]).toBe('143.47');
    expect(t.rows[0][vr]).toBe('');
    expect(t.rows[1][v]).toBe('99.00');
    expect(t.rows[1][vr]).toBe('+5.00%');
  });

  it('②d 不回归:518.46-21.28% 与 0.00-100.00% 照旧拆对', () => {
    const t = cleanTable({
      headers: ['商品', '金额'],
      rows: [['甲ID:1', '518.46-21.28%'], ['乙ID:2', '0.00-100.00%']],
    });
    const v = t.headers.indexOf('金额');
    const vr = t.headers.indexOf('金额环比');
    expect(t.rows[0][v]).toBe('518.46');
    expect(t.rows[0][vr]).toBe('-21.28%');
    expect(t.rows[1][v]).toBe('0.00');
    expect(t.rows[1][vr]).toBe('-100.00%');
  });

  it('🔴 通用性:纯数字列(无尾随环比)不被误拆出空环比列', () => {
    const t = cleanTable({
      headers: ['商品', '数量'],
      rows: [['甲ID:1', '10'], ['乙ID:2', '5']],
    });
    expect(t.headers).toContain('数量');
    expect(t.headers).not.toContain('数量环比'); // 无环比形态 → 不拆
  });

  it('③ 整列全空 → 丢(第二列商品图/勾选列消失)', () => {
    const t = cleanTable(raw);
    expect(t.headers).not.toContain('');
    expect(t.rows.every(r => r.length === t.headers.length)).toBe(true);
  });

  it('④ 非数据行(无 ID:数字)被剔除', () => {
    const t = cleanTable(raw);
    expect(t.rows).toHaveLength(2); // 尾部按钮行被滤掉
    expect(JSON.stringify(t.rows)).not.toContain('智能诊断建议');
  });

  it('🔴 通用性:普通表(无 ID、无环比粘连)基本原样,不被瞎拆', () => {
    const plain = { headers: ['名称', '数量'], rows: [['苹果', '3'], ['梨', '5']] };
    const t = cleanTable(plain);
    expect(t.headers).toEqual(['名称', '数量']);
    expect(t.rows).toEqual([['苹果', '3'], ['梨', '5']]);
  });
});

describe('findNextPageControl — 分页容器内的通用识别(须在 pager 内,避开 tabs)', () => {
  it('分页容器内 class 含 next 的箭头也能识别', () => {
    const pager = frag('<div class="pagination"><a class="prev-btn">‹</a><a class="btn-next">›</a></div>');
    expect(findNextPageControl(pager)?.getAttribute('class')).toBe('btn-next');
  });
  it('分页容器内 aria-label=下一页 的按钮能识别', () => {
    const pager = frag('<div class="pagination"><button aria-label="下一页"><svg></svg></button></div>');
    expect(findNextPageControl(pager)?.tagName.toLowerCase()).toBe('button');
  });
  it('分页里只有「上一页」→ null(不误当下一页)', () => {
    const pager = frag('<div class="pagination"><a class="prev">上一页</a><a>1</a></div>');
    expect(findNextPageControl(pager)).toBeNull();
  });
});

describe('findNextPageControl — 精准锚 antd 分页,不误抓标签页切换箭头', () => {
  it('🔴 sycm 形态:分页 .ant-pagination-next + 干扰项 ant-tabs-tab-next → 选中分页的下一页,不选标签页', () => {
    const page = frag(`
      <div id="page">
        <div class="ant-tabs"><span class="ant-tabs-tab-next"><i>›</i></span></div>
        <div class="ant-pagination">
          <li class="ant-pagination-prev"><a>上一页</a></li>
          <li class="ant-pagination-item">1</li>
          <li class="ant-pagination-item">2</li>
          <li class="ant-pagination-next"><a>下一页</a></li>
        </div>
      </div>`);
    const picked = findNextPageControl(page)!;
    expect(picked.closest('.ant-pagination-next')).not.toBeNull(); // 命中分页 next
    expect(picked.closest('.ant-tabs')).toBeNull();                // 不是标签页
  });

  it('禁用态 .ant-pagination-next.ant-pagination-disabled → null(到底不再翻)', () => {
    const page = frag(`
      <div class="ant-pagination">
        <li class="ant-pagination-item">2</li>
        <li class="ant-pagination-next ant-pagination-disabled" aria-disabled="true"><a>下一页</a></li>
      </div>`);
    expect(findNextPageControl(page)).toBeNull();
  });

  it('只有标签页 ant-tabs-tab-next、没有分页 → null(不再误当下一页)', () => {
    const page = frag('<div class="ant-tabs"><span class="ant-tabs-tab-next">›</span></div>');
    expect(findNextPageControl(page)).toBeNull();
  });

  it('非 antd 分页容器 [class*=pagination] 内的「下一页」也能识别', () => {
    const page = frag('<div class="my-pagination"><a class="prev">上一页</a><a class="nextbtn">下一页</a></div>');
    expect(cellText(findNextPageControl(page)!)).toBe('下一页');
  });
});

describe('rowKeySignature — antd data-row-key 翻页判定+去重键', () => {
  it('取所有 data-row-key 排序拼接', () => {
    const t = frag('<div><div data-row-key="1002">b</div><div data-row-key="1001">a</div></div>');
    expect(rowKeySignature(t)).toBe('1001,1002');
  });
  it('无 data-row-key → 空串(调用方退回文本比较)', () => {
    expect(rowKeySignature(frag('<div><div>x</div></div>'))).toBe('');
  });
  it('两页 row-key 不同 → 签名不同(能判定翻页真的换了行)', () => {
    const p1 = frag('<div><div data-row-key="1">a</div><div data-row-key="2">b</div></div>');
    const p2 = frag('<div><div data-row-key="3">c</div><div data-row-key="4">d</div></div>');
    expect(rowKeySignature(p1)).not.toBe(rowKeySignature(p2));
  });
});

describe('rowsToCsv — RFC4180 转义', () => {
  it('含逗号/引号/百分号的字段正确转义', () => {
    const csv = rowsToCsv({
      headers: ['名称', '金额', '备注'],
      rows: [['裙子,红', '1,083.00', '含"引号"'], ['鞋', '120.00', '+96.20%']],
    });
    expect(csv).toBe(
      '名称,金额,备注\r\n' +
      '"裙子,红","1,083.00","含""引号"""\r\n' +
      '鞋,120.00,+96.20%'
    );
  });
  it('无表头时补 列1..列N', () => {
    const csv = rowsToCsv({ headers: [], rows: [['x', 'y'], ['z', 'w']] });
    expect(csv.split('\r\n')[0]).toBe('列1,列2');
  });
});
