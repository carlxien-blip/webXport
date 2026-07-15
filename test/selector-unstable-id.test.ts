// Regression tests 锁定「随机 id 兜底」两层修复(2026-07-09,alimama one.alimama.com)。
//
// 真实 bug:回放点击兜底选择器烧死在录制时抓的随机 id
//   #mx_47453 / #trigger_mx_5150 / #toggle_mx_20147 —— 每次 render 都变、永不再匹配。
// 修法:
//   ① 录制时 describeElement/buildXPath 用 isUnstableId 认出这类 id、不再烧进 css/xpath;
//   ② 回放时 relaxUnstableCssIds 把 css 里的 #<unstableId> 换成 *,isUnstableIdXPath 跳过
//      纯 id 的 xpath —— 落到 text/attr 评分兜底,救已经录坏的老 recording。

import { describe, it, expect } from 'vitest';
import { isUnstableId, relaxUnstableCssIds, isUnstableIdXPath } from '../src/shared/selector';

// 4 个真实上报的随机 id（trigger_mx_7839 = 2026-07-14 报错库第三个用户流）
const REAL_RANDOM = ['mx_47453', 'trigger_mx_5150', 'toggle_mx_20147', 'trigger_mx_7839'];

describe('isUnstableId — ① 录制时认出随机 id', () => {
  for (const id of REAL_RANDOM) {
    it(`flags real random id: ${id}`, () => {
      expect(isUnstableId(id)).toBe(true);
    });
  }

  it('still flags the old hash-like shape (RANDOM_HASH_RE)', () => {
    expect(isUnstableId('abc123def')).toBe(true);
    expect(isUnstableId('el-9f8a7b6c')).toBe(true);
  });

  it('keeps hand-written stable ids stable (no false positives)', () => {
    // (note: 'header'/'submit'/'sidebar' etc. are already flagged by the pre-existing
    //  RANDOM_HASH_RE 6+ alnum-run rule — unchanged by this task. These are ids that
    //  stay stable under the full ruleset.)
    for (const id of ['app', 'root', 'main-nav', 'login_form', 'export-btn', 'tab', 'nav']) {
      expect(isUnstableId(id)).toBe(false);
    }
  });

  it('does NOT over-flag small numeric suffixes (only 3+ digit runs are unstable)', () => {
    // guards the two NEW digit clauses from eating legit ids like tab2 / col-12 / h1
    for (const id of ['tab2', 'h1', 'col-12', 'grid-9', 'step-3']) {
      expect(isUnstableId(id)).toBe(false);
    }
  });
});

describe('relaxUnstableCssIds — ② 回放时剥掉随机 #id 段', () => {
  it('replaces a trailing #<randomId> compound with * (structure kept)', () => {
    expect(relaxUnstableCssIds('#app > div.panel > #mx_47453'))
      .toBe('#app > div.panel > *');
  });

  it('handles the two other real ids', () => {
    expect(relaxUnstableCssIds('#trigger_mx_5150')).toBe('*');
    expect(relaxUnstableCssIds('div.bar > #toggle_mx_20147')).toBe('div.bar > *');
  });

  it('leaves selectors WITHOUT unstable ids untouched (no regression)', () => {
    for (const css of ['#app > div.panel > span', 'div.header > a.link', 'nav#main-nav > ul > li', '#login_form input']) {
      expect(relaxUnstableCssIds(css)).toBe(css);
    }
  });
});

describe('生产真实兜底选择器走完整 tryCss 松弛管线（2026-07-14 报错库原样字符串）', () => {
  // 镜像 src/shared/selector.ts tryCss 的松弛顺序：先剥 [data-*="…"]，再松弛 #<unstableId>。
  // 这里锁定的是「松弛后的选择器里不再残留死 id / 死 data 值」——若 tryCss 的管线改了，
  // 这组测试要跟着改（它是行为规格，不是实现引用）。
  const relaxPipeline = (css: string) =>
    relaxUnstableCssIds(css.replace(/\[data-[\w-]+="[^"]*"\]/g, ''));

  it('#mx_47453 + [data-btn="mx_47453_btn"]（26 条报错的用户流 1）→ 死 id 与 data 值全剥掉', () => {
    expect(relaxPipeline('#mx_47453 > button.asiYyskNaY-custom-gradient[data-btn="mx_47453_btn"] > span'))
      .toBe('* > button.asiYyskNaY-custom-gradient > span');
  });

  it('#trigger_mx_5150 > div > span.mx-trigger-label（用户流 2）→ 结构 + 稳定 class 保留', () => {
    expect(relaxPipeline('#trigger_mx_5150 > div > span.mx-trigger-label'))
      .toBe('* > div > span.mx-trigger-label');
  });

  it('#trigger_mx_7839 > div > span.mx-trigger-label（用户流 3，4 位数字同型）', () => {
    expect(relaxPipeline('#trigger_mx_7839 > div > span.mx-trigger-label'))
      .toBe('* > div > span.mx-trigger-label');
  });
});

describe('isUnstableIdXPath — ② 回放时跳过纯随机 id 的 xpath', () => {
  it('flags a pure unstable-id xpath', () => {
    for (const id of REAL_RANDOM) {
      expect(isUnstableIdXPath(`//*[@id="${id}"]`)).toBe(true);
    }
  });

  it('does NOT flag a stable-id xpath or a structural xpath', () => {
    expect(isUnstableIdXPath('//*[@id="main-nav"]')).toBe(false);
    expect(isUnstableIdXPath('//body/div[1]/a[2]')).toBe(false);
  });
});
