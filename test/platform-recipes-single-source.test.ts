// 平台配方的「两份数据别各走各的」漂移锁(2026-08-17 立)。
//
// 两个家:
//   - 给人读的清单 = docs/platform-recipes.md  (17 条,含低置信度那 8 条)
//   - 界面真读的值 = src/shared/recipes.ts     (只收高/中置信度的 9 条)
//
// 人数 / 运行次数 / 耗时全是**手抄**过去的。改一边另一边不会红,时间一长必然对不上,
// 而界面上写的是「有 N 个人这么导过」—— 数字错了就是拿假证据劝人照着点。
// 照 test/pricing-single-source.test.ts 的思路上锁:数字对不上当场红。
//
// 🔴 这条测试**不判断谁对**。红了就把两边都翻出来看,别顺手改一边让它变绿。

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { RECIPES, RECIPES_COLLECTED_AT } from '../src/shared/recipes';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOC = join(__dirname, '..', 'docs', 'platform-recipes.md');
const doc = readFileSync(DOC, 'utf8');

interface DocRecipe {
  heading: string;
  url: string;
  confidence: '高' | '中' | '低';
  users: number;
  runs: number;
  medianSeconds: number;
  maxSeconds: number;
}

/** 把 md 里每个「### 配方 N」块拆出来,只抓对账要用的那几个数字。 */
function parseDoc(md: string): DocRecipe[] {
  const out: DocRecipe[] = [];
  const blocks = md.split(/^### /m).slice(1);
  for (const raw of blocks) {
    const block = raw.split(/^## /m)[0];
    const heading = block.split('\n')[0].trim();
    if (!heading.startsWith('配方')) continue;

    const conf = heading.match(/置信度[:：]\s*\*\*(高|中|低)\*\*/);
    // 页面那行的反引号里是「域名 + 路径 + 井号路由段」
    const pageLine = block.split('\n').find((l) => l.includes('**页面**')) ?? '';
    const url = (pageLine.match(/`([^`\s]+\.[^`\s]+)`/) ?? [])[1];
    // 🔴 必须锚到「支撑」「典型耗时」那两行本身，不能在整块里瞎捞：配方 1 的步骤说明里
    // 写着「短版(4 个用户)」，整块 match 会先捞到 4，把对的数据判成漂移。
    const lineWith = (kw: string) => block.split('\n').find((l) => l.includes(kw)) ?? '';
    const supportLine = lineWith('**支撑**');
    const timingLine = lineWith('**典型耗时**');
    const users = supportLine.match(/(\d+)\s*个用户/);
    const runs = supportLine.match(/(\d+)\s*次成功运行/);
    const median = timingLine.match(/中位数\s*\*\*(\d+)\s*秒\*\*/);
    const range = timingLine.match(/范围\s*(\d+)\s*[-–—~]\s*(\d+)\s*秒/);

    if (!conf || !url || !users || !runs || !median || !range) {
      throw new Error(
        `docs/platform-recipes.md 的「${heading}」这块解析不出来(置信度/页面/用户数/运行次数/中位数/范围 缺了一样)。` +
          `\n改文档格式可以，但得同步改这个测试的正则 —— 不然对账就是假的。`
      );
    }
    out.push({
      heading,
      url,
      confidence: conf[1] as DocRecipe['confidence'],
      users: Number(users[1]),
      runs: Number(runs[1]),
      medianSeconds: Number(median[1]),
      maxSeconds: Number(range[2]),
    });
  }
  return out;
}

const docRecipes = parseDoc(doc);
/** 代码里那条的匹配键，拼出来正好是 md 里页面那行的写法。 */
const keyOf = (r: { host: string; path: string; hash: string }) => `${r.host}${r.path}${r.hash}`;

describe('前提：文档还是能解析的形状', () => {
  it('17 条配方全都解析出来了', () => {
    expect(docRecipes).toHaveLength(17);
  });

  it('采集日期两边一致(改日期 = 重新采过一批,标题和常量一起改)', () => {
    expect(doc.split('\n')[0]).toContain(RECIPES_COLLECTED_AT);
  });
});

describe('两份数据对账(漂移即红)', () => {
  it('条数：文档里高/中置信度的条数 = 代码里收的条数', () => {
    const eligible = docRecipes.filter((d) => d.confidence !== '低');
    expect(eligible).toHaveLength(RECIPES.length);
  });

  it('代码里每一条都在文档里找得到，且数字逐个对上', () => {
    for (const r of RECIPES) {
      const key = keyOf(r);
      const d = docRecipes.find((x) => x.url === key);
      expect(d, `代码里的 ${key}（${r.platform} ${r.page}）在 docs/platform-recipes.md 里找不到`).toBeTruthy();
      if (!d) continue;
      expect({ key, ...pick(r) }).toEqual({ key, ...pick(d) });
    }
  });

  it('置信度也对得上（文档写「低」的一条都不许进代码）', () => {
    for (const r of RECIPES) {
      const d = docRecipes.find((x) => x.url === keyOf(r));
      if (!d) continue;
      expect(d.confidence, `${r.platform} ${r.page}`).toBe(r.confidence === 'high' ? '高' : '中');
    }
  });

  it('反过来也要成立：文档里高/中的每一条，代码里都得有', () => {
    const codeKeys = new Set(RECIPES.map(keyOf));
    const missing = docRecipes
      .filter((d) => d.confidence !== '低')
      .filter((d) => !codeKeys.has(d.url))
      .map((d) => `${d.heading} → ${d.url}`);
    expect(missing, '文档里升成高/中了，但界面上还没有').toEqual([]);
  });

  it('文档里「低」的那些一条都没混进代码', () => {
    const codeKeys = new Set(RECIPES.map(keyOf));
    const leaked = docRecipes.filter((d) => d.confidence === '低' && codeKeys.has(d.url));
    expect(leaked.map((d) => d.heading), '低置信度只有 1 个用户录过，Carl 2026-08-17 拍了不展示').toEqual([]);
  });
});

/** 对账只比这四个数。步骤文字不比 —— 文档里是给人读的带占位符写法，代码里是界面真显示的。 */
function pick(r: { users: number; runs: number; medianSeconds: number; maxSeconds: number }) {
  return { users: r.users, runs: r.runs, medianSeconds: r.medianSeconds, maxSeconds: r.maxSeconds };
}
