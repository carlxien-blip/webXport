import { findElement, extractText } from '../shared/selector';
import { checkSafety } from '../shared/safety';
import { frameMatches } from '../shared/frame';
import { extractTable, dedupeAppend, findNextPageControl, summarizeContainer, firstDataRowHtml, debugNextPageCandidates, describeTableSearch } from '../shared/table-extract';
import type { ContentToBackground } from '../shared/messages';
import type { Script, Step, ClickStep, InputStep, WaitStep, ReadTableStep } from '../shared/types';

const STEP_TIMEOUT_MS = 30_000;
// Randomized so replay paces look like human input, not fixed-interval bot ticks.
const ACTION_GAP_MIN_MS = 300;
const ACTION_GAP_MAX_MS = 1500;

function actionGapMs(): number {
  return ACTION_GAP_MIN_MS + Math.random() * (ACTION_GAP_MAX_MS - ACTION_GAP_MIN_MS);
}

let isActive = false;
let abortRequested = false;

export function isReplayActive(): boolean {
  return isActive;
}

export function abortReplay(): void {
  abortRequested = true;
  console.log('[webxport] abortReplay flagged');
}

export async function replay(script: Script, fromIndex: number): Promise<void> {
  if (isActive) return;
  isActive = true;
  abortRequested = false;
  console.log('[webxport] replay start:', script.name, 'fromIndex:', fromIndex, 'totalSteps:', script.steps.length);
  try {
    for (let i = fromIndex; i < script.steps.length; i++) {
      if (abortRequested) {
        console.log('[webxport] replay aborted at step', i);
        reportFailed(i, '用户中止');
        return;
      }
      const step = script.steps[i];
      const stepFrameUrl = 'frameUrl' in step ? step.frameUrl : undefined;
      if (!frameMatches(stepFrameUrl, location.href)) {
        console.log('[webxport] step', i, 'frame mismatch, requesting switch to', stepFrameUrl);
        reportFrameSwitch(i);
        return;
      }
      try {
        await runStep(step, i);
        reportDone(i);
      } catch (e) {
        console.log('[webxport] step', i, 'failed:', (e as Error).message);
        reportFailed(i, (e as Error).message);
        return;
      }
      await sleep(actionGapMs());
    }
    console.log('[webxport] replay complete');
    reportComplete();
  } finally {
    isActive = false;
  }
}

async function runStep(step: Step, index: number): Promise<void> {
  switch (step.kind) {
    case 'click':
      return runClick(step);
    case 'input':
      return runInput(step);
    case 'wait':
      return runWait(step);
    case 'read-table':
      return runReadTable(step, index);
  }
}

/** DOM 读取步骤:定位标记的表 → 逐行×逐格读渲染文本 → 经典页码翻页聚合去重 → 回传给
 *  background 存 CSV。全程只读已渲染 DOM,零额外网络请求(风控最友好、无 sign)。 */
const READ_TABLE_RENDER_TIMEOUT_MS = 10_000;

/** 轮询标记容器直到它至少有 1 行数据(重 React 页首屏晚渲染)或超时。返回读到的第一版表。 */
async function waitForRenderedRows(selector: import('../shared/types').SelectorBundle, timeoutMs: number): Promise<Element | null> {
  const start = Date.now();
  let last: Element | null = null;
  while (Date.now() - start < timeoutMs) {
    if (abortRequested) break;
    const el = findElement(selector);
    if (el) {
      last = el;
      if (extractTable(el).rows.length > 0) return el;
    }
    await sleep(200);
  }
  return last;
}

async function runReadTable(step: ReadTableStep, index: number): Promise<void> {
  // 先等容器出现,再等它渲染出行——sycm 这类重 React 页 1 秒就读会读到空表(2026-07-24 栽点)。
  await waitForElement(step.selector, STEP_TIMEOUT_MS);
  const root = await waitForRenderedRows(step.selector, READ_TABLE_RENDER_TIMEOUT_MS);
  if (!root) throw new Error('标记的表格容器没找到（选择器没命中,或页面结构变了）');

  const first = extractTable(root);
  let rows = first.rows;
  const headers = first.headers;

  // 经典页码翻页:点「下一页」(可见且未禁用)→ 等重渲染 → 再读 → 去重累加。
  // 停止条件:找不到/禁用「下一页」、页数到上限、或某页没带来新行。
  const maxPages = step.maxPages ?? 1;
  for (let p = 1; p < maxPages; p++) {
    if (abortRequested) break;
    const next = findNextPageControl(document);
    if (!next || !isInteractable(next)) break;
    clickElement(next);
    await waitForMutationQuiet(3000);
    await waitForRenderedRows(step.selector, 5000); // 等下一页行稳定再读
    await sleep(actionGapMs());
    const rootAgain = findElement(step.selector) ?? root;
    const before = rows.length;
    rows = dedupeAppend(rows, extractTable(rootAgain).rows);
    if (rows.length === before) break; // 没有新行 → 到底了
  }

  if (rows.length === 0) {
    // 结构诊断进错误消息 → replay/step-failed → 背景 log-buffer → get_recent_logs 可捞,
    // 下次失败不用 Carl 手抓 DOM 就能看真实结构。
    throw new Error('标记的表格里没读到任何数据行（选择器命中但没解析出行）| ' + summarizeContainer(root) + ' | ' + describeTableSearch(root));
  }
  // 诊断随成功结果一并回传:第一条数据行 outerHTML + 「下一页」候选,让协调者验证清洗/翻页。
  send({
    type: 'replay/table-data',
    index,
    headers,
    rows,
    label: step.label,
    firstRowHtml: firstDataRowHtml(root),
    nextPageCandidates: debugNextPageCandidates(document),
  });
}

async function runClick(step: ClickStep): Promise<void> {
  const el = await waitForElement(step.selector, STEP_TIMEOUT_MS);
  const safety = checkSafety(extractText(el));
  if (!safety.safe) {
    throw new Error(`安全守护拒绝点击：元素文本含「${safety.matched}」`);
  }
  clickElement(el);
}

/** el 可能是 SVGElement（按钮里的图标 svg）等非 HTMLElement——SVGElement 没有 .click()，
 *  直接调会抛「t.click is not a function」（小红书录制点到图标时踩过，跨平台通用）。
 *  优先用原生 .click()（对真实导航/下载最可靠），没有就派发一个会冒泡的合成 click，
 *  让祖先上真正的按钮 handler 接住。 */
function clickElement(el: Element): void {
  const native = (el as Partial<HTMLElement>).click;
  if (typeof native === 'function') {
    (el as HTMLElement).click();
    return;
  }
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
}

async function runInput(step: InputStep): Promise<void> {
  const el = await waitForElement(step.selector, STEP_TIMEOUT_MS);
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
    throw new Error('目标元素不是输入控件');
  }
  el.focus();
  el.value = step.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function runWait(step: WaitStep): Promise<void> {
  if (step.reason === 'mutation-quiet') {
    await waitForMutationQuiet(step.timeoutMs);
  } else {
    await sleep(Math.min(step.timeoutMs, 5000));
  }
}

async function waitForElement(selector: import('../shared/types').SelectorBundle, timeoutMs: number): Promise<Element> {
  const start = Date.now();
  let triedHoverReveal = false;
  while (Date.now() - start < timeoutMs) {
    const el = findElement(selector);
    if (el) {
      if (isInteractable(el)) return el;

      // Element exists but is hidden — try once to reveal it by dispatching
      // hover events up the ancestor chain. Works for JS-driven menus that
      // listen to mouseenter/pointerover; pure CSS :hover menus stay shut.
      if (!triedHoverReveal) {
        triedHoverReveal = true;
        console.log('[webxport] target hidden, attempting hover reveal');
        revealByAncestorHover(el);
        await sleep(400);
        const refound = findElement(selector);
        if (refound && isInteractable(refound)) return refound;
      }
    }
    await sleep(150);
  }
  throw new Error(`超时未找到元素（${timeoutMs}ms）：${selector.css.slice(0, 80)}`);
}

function revealByAncestorHover(target: Element): void {
  let curr: Element | null = target;
  while (curr && curr !== document.body) {
    dispatchHoverEvents(curr);
    curr = curr.parentElement;
  }
}

function dispatchHoverEvents(el: Element): void {
  const mouseInit: MouseEventInit = { bubbles: true, cancelable: true, view: window };
  el.dispatchEvent(new MouseEvent('mouseover', mouseInit));
  el.dispatchEvent(new MouseEvent('mouseenter', { ...mouseInit, bubbles: false }));
  if (typeof PointerEvent !== 'undefined') {
    const ptr: PointerEventInit = { bubbles: true, cancelable: true, view: window, pointerType: 'mouse' };
    el.dispatchEvent(new PointerEvent('pointerover', ptr));
    el.dispatchEvent(new PointerEvent('pointerenter', { ...ptr, bubbles: false }));
  }
}

function isInteractable(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const style = getComputedStyle(el as HTMLElement);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return true;
}

async function waitForMutationQuiet(timeoutMs: number, quietMs = 500): Promise<void> {
  return new Promise((resolve) => {
    let timer: number | null = null;
    const arm = () => {
      if (timer !== null) clearTimeout(timer);
      timer = window.setTimeout(() => {
        observer.disconnect();
        resolve();
      }, quietMs);
    };
    const observer = new MutationObserver(arm);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    arm();
    window.setTimeout(() => {
      observer.disconnect();
      resolve();
    }, timeoutMs);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function reportDone(index: number) {
  send({ type: 'replay/step-done', index });
}

function reportFailed(index: number, error: string) {
  send({ type: 'replay/step-failed', index, error });
}

function reportComplete() {
  send({ type: 'replay/complete' });
}

function reportFrameSwitch(index: number) {
  send({ type: 'replay/frame-switch', index });
}

function send(msg: ContentToBackground) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}
