// 尾部关弹窗步骤容错 + 平台化 drain 窗口 —— 行为锁。
//
// 背景（2026-07-16 淘宝星河 adstar 5 连报诊断）：click replay 前 12 步全过、
// 导出已触发，最后一步等 `button.mux-modal-close` 30s 超时 → run 判死 +
// cancelDrain → 50-80s 后真文件落地时 session 已亡。容错认定必须收窄——
// 下面一半用例是防误杀：真业务步骤失败绝不能被包装成成功。

import { describe, it, expect } from 'vitest';
import {
  isTolerableTrailingFailure,
  initialDrainMs,
  DRAIN_INITIAL_DEFAULT_MS,
  DRAIN_INITIAL_SLOW_MS,
} from '../src/shared/replay-tolerance';
import type { Step, SelectorBundle } from '../src/shared/types';

function sel(css: string): SelectorBundle {
  return { css, xpath: '', textContent: null, tagName: 'BUTTON', attributes: {} };
}
function click(css: string): Step {
  return { kind: 'click', selector: sel(css), recordedAt: 0 };
}
function input(css: string, value = 'x'): Step {
  return { kind: 'input', selector: sel(css), value, recordedAt: 0 };
}
function wait(): Step {
  return { kind: 'wait', reason: 'mutation-quiet', timeoutMs: 5000 };
}

// 真实报错串（replayer.ts waitForElement）+ payload 里的真实选择器
const TIMEOUT_ERR =
  '超时未找到元素（30000ms）：button.mux-modal-close > span.mux-modal-close-x > span.mux-i';
const MUX_CLOSE = 'button.mux-modal-close > span.mux-modal-close-x > span.mux-icon-close.mux-icon';
const MUX_MODAL_CONTAINER = 'div.mux-modal-root > div.mux-modal-wrap.mux-modal-centered > div.mux-modal';

describe('isTolerableTrailingFailure — 容错命中', () => {
  it('末步关弹窗超时（淘宝星河真实栽点）→ 容错', () => {
    const steps = [click('button.export'), click(MUX_CLOSE)];
    expect(isTolerableTrailingFailure(steps, 1, TIMEOUT_ERR)).toBe(true);
  });

  it('关弹窗后面只剩 wait 步 → 容错', () => {
    const steps = [click('button.export'), click(MUX_CLOSE), wait()];
    expect(isTolerableTrailingFailure(steps, 1, TIMEOUT_ERR)).toBe(true);
  });

  it('连续两个关弹窗步，第一个失败 → 容错（剩下的也全是关弹窗）', () => {
    const steps = [click('button.export'), click('button.ant-modal-close'), click(MUX_CLOSE)];
    expect(isTolerableTrailingFailure(steps, 1, TIMEOUT_ERR)).toBe(true);
  });

  it('主流 UI 库 close 命名都认（antd / element / 通用 close-btn / icon-close）', () => {
    for (const css of [
      'button.ant-modal-close > span.ant-modal-close-x',
      'div.el-dialog__headerbtn > i.el-dialog__close',
      'span.close-btn',
      'i.icon-close',
    ]) {
      const steps = [click('button.export'), click(css)];
      expect(isTolerableTrailingFailure(steps, 1, TIMEOUT_ERR), css).toBe(true);
    }
  });
});

describe('isTolerableTrailingFailure — 防误杀', () => {
  it('等弹层容器本身（div.mux-modal，非 close）超时 = 业务步骤 → 不容错', () => {
    const steps = [click('button.export'), click(MUX_MODAL_CONTAINER)];
    expect(isTolerableTrailingFailure(steps, 1, TIMEOUT_ERR)).toBe(false);
  });

  it('关弹窗步骤之后还有真业务步骤（点下载）→ 不容错', () => {
    const steps = [click(MUX_CLOSE), click('a.download-row-btn')];
    expect(isTolerableTrailingFailure(steps, 0, TIMEOUT_ERR)).toBe(false);
  });

  it('关弹窗步骤之后还有 input 步骤 → 不容错', () => {
    const steps = [click(MUX_CLOSE), input('input.date-picker')];
    expect(isTolerableTrailingFailure(steps, 0, TIMEOUT_ERR)).toBe(false);
  });

  it('安全守护拒绝点击 ≠ 超时 → 不容错', () => {
    const steps = [click('button.export'), click(MUX_CLOSE)];
    expect(isTolerableTrailingFailure(steps, 1, '安全守护拒绝点击：元素文本含「删除」')).toBe(false);
  });

  it('末步是导出按钮（非关弹窗）超时 → 不容错', () => {
    const steps = [click('button.date-ok'), click('button.export-btn > span')];
    expect(isTolerableTrailingFailure(steps, 1, TIMEOUT_ERR)).toBe(false);
  });

  it('失败步骤是 input / wait → 不容错', () => {
    expect(isTolerableTrailingFailure([input('input.close-btn')], 0, TIMEOUT_ERR)).toBe(false);
    expect(isTolerableTrailingFailure([wait()], 0, TIMEOUT_ERR)).toBe(false);
  });

  it('索引越界 → 不容错', () => {
    const steps = [click(MUX_CLOSE)];
    expect(isTolerableTrailingFailure(steps, 5, TIMEOUT_ERR)).toBe(false);
    expect(isTolerableTrailingFailure(steps, -1, TIMEOUT_ERR)).toBe(false);
  });
});

describe('initialDrainMs — 平台化 drain 窗口', () => {
  it('adstar.alimama.com（淘宝星河，慢异步导出）→ 180s', () => {
    expect(initialDrainMs('https://adstar.alimama.com/portal/v2/pages/home/index.htm')).toBe(DRAIN_INITIAL_SLOW_MS);
    expect(initialDrainMs('https://adstar.alimama.com/portal/v2/pages/myAdstar/project/list.htm')).toBe(DRAIN_INITIAL_SLOW_MS);
  });

  it('其他平台维持默认 20s（含 alimama 全家桶的其他子域）', () => {
    for (const u of [
      'https://one.alimama.com/index.html',
      'https://sycm.taobao.com/portal/home.htm',
      'https://qianchuan.jinritemai.com/dashboard',
      'https://ark.xiaohongshu.com/app-datacenter',
    ]) {
      expect(initialDrainMs(u), u).toBe(DRAIN_INITIAL_DEFAULT_MS);
    }
  });

  it('恶心输入不炸：非法 URL / undefined → 默认 20s', () => {
    expect(initialDrainMs('not a url')).toBe(DRAIN_INITIAL_DEFAULT_MS);
    expect(initialDrainMs(undefined)).toBe(DRAIN_INITIAL_DEFAULT_MS);
    // 域名后缀撞名（evil-adstar.alimama.com.cn）不能误命中
    expect(initialDrainMs('https://adstar.alimama.com.evil.cn/x')).toBe(DRAIN_INITIAL_DEFAULT_MS);
  });
});
