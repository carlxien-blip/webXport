import { findElement, extractText } from '../shared/selector';
import { checkSafety } from '../shared/safety';
import { frameMatches } from '../shared/frame';
import { pickRichestTextContainer, assembleRegionOutput, findNextPageControl, summarizeContainer, firstDataRowHtml, debugNextPageCandidates, describeTableSearch, describeTablePick, rowKeySignature, effectiveMaxPages, truncationWarningLine } from '../shared/table-extract';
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

/** 轮询直到标记区域(爬到富文本容器后)出现实质渲染文本(含 ID:数字 或够长)或超时。
 *  重 React 页(sycm)首屏晚渲染,1 秒就读会读到空。 */
async function waitForRenderedText(selector: import('../shared/types').SelectorBundle, timeoutMs: number): Promise<Element | null> {
  const start = Date.now();
  let last: Element | null = null;
  while (Date.now() - start < timeoutMs) {
    if (abortRequested) break;
    const el = findElement(selector);
    if (el) {
      last = el;
      const txt = pickRichestTextContainer(el).textContent ?? '';
      if (/ID[:：]\s*\d/.test(txt) || txt.trim().length > 80) return el;
    }
    await sleep(200);
  }
  return last;
}

/** 区域可见渲染文本:优先 innerText(只含可见文本 → 天然跳过 antd 空壳表);退回 textContent。 */
function regionInnerText(el: Element): string {
  const t = (el as HTMLElement).innerText;
  return t && t.trim().length > 0 ? t : (el.textContent ?? '');
}

/** 点下一页后轮询,直到数据行的 data-row-key 集合【变了】(新一页渲染出来)或超时。
 *  无 data-row-key(sig 为空)的表:等一小会兜底,由调用方退回文本比较。 */
async function waitForRowKeysChange(selector: import('../shared/types').SelectorBundle, prevSig: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (abortRequested) break;
    const el = findElement(selector);
    if (el) {
      const sig = rowKeySignature(pickRichestTextContainer(el));
      if (!sig) { await sleep(600); return; } // 没有 row-key → 退回文本比较,略等即可
      if (sig !== prevSig) return;
    }
    await sleep(200);
  }
}

/** 🆕 默认路径(2026-07-24 架构掉头):抓标记区域渲染文本 + 引导头 → 存 .txt 交调用的 AI agent
 *  自己解析(插件不硬解析)。innerText 不依赖 DOM 行结构 → 绕开 antd 空壳/多表骨架那个坑。 */
async function runReadTable(step: ReadTableStep, index: number): Promise<void> {
  await waitForElement(step.selector, STEP_TIMEOUT_MS);
  const found = await waitForRenderedText(step.selector, READ_TABLE_RENDER_TIMEOUT_MS);
  if (!found) throw new Error('标记的表格容器没找到（选择器没命中,或页面结构变了）');
  const marked = findElement(step.selector) ?? found;

  const region0 = pickRichestTextContainer(marked); // 空壳/稀疏则爬到含数据文本的富容器
  const pageTexts: string[] = [regionInnerText(region0)];
  const pageTrace: string[] = [`p1 rows=${rowKeySignature(region0).split(',').filter(Boolean).length}`];

  // antd 分页翻页:点 .ant-pagination-next → 等【数据行真的换了】(data-row-key 集合变化)再抓;
  // 到无下一页/禁用/达 maxPages/行没变 停。多页文本按 --- 第N页 --- 拼接。
  // maxPages 走地板 50(老脚本 baked=20 不重录也享受 50);brokeEarly 区分"真到底"vs"达上限被截断"。
  const maxPages = effectiveMaxPages(step.maxPages);
  let prevSig = rowKeySignature(region0);
  const seenSigs = new Set<string>([prevSig].filter(Boolean));
  let brokeEarly = false; // true = 因真到底/行没变/中止而停(数据完整);false 到循环结束 = 达 maxPages 上限
  for (let p = 1; p < maxPages; p++) {
    if (abortRequested) { brokeEarly = true; break; }
    const next = findNextPageControl(document);
    if (!next || !isInteractable(next)) { pageTrace.push('停:没有可点的下一页(真到底)'); brokeEarly = true; break; }
    const nextDesc = (next.getAttribute('class') || next.tagName).slice(0, 32);
    clickElement(next);
    await waitForMutationQuiet(3000);
    await waitForRowKeysChange(step.selector, prevSig, 6000); // 等行真的换了
    await sleep(actionGapMs());
    const region = pickRichestTextContainer(findElement(step.selector) ?? marked);
    const sig = rowKeySignature(region);
    const t = regionInnerText(region);
    // 行签名变了(有 data-row-key)优先;没有 row-key 时退回整页文本比较。
    const changed = sig ? (sig !== prevSig && !seenSigs.has(sig)) : !pageTexts.includes(t);
    if (!changed) { pageTrace.push(`点[${nextDesc}] 行没变→停(到底/重复,rows=${sig.split(',').filter(Boolean).length})`); brokeEarly = true; break; }
    pageTexts.push(t);
    pageTrace.push(`点[${nextDesc}] → 第${p + 1}页 rows=${sig.split(',').filter(Boolean).length}`);
    prevSig = sig;
    if (sig) seenSigs.add(sig);
  }
  // 截断判定:循环没 break(跑满 maxPages)且此刻仍有可点的下一页 = 被上限截断,数据不全 → 大声警告。
  const stillMore = !!findNextPageControl(document) && isInteractable(findNextPageControl(document)!);
  const truncated = !brokeEarly && stillMore;
  if (truncated) pageTrace.push(`⚠️ 达上限 ${maxPages} 页仍有下一页 → 数据可能不完整`);

  if (pageTexts.every(t => t.trim().length === 0)) {
    // 结构诊断进错误 → replay/step-failed → 背景 log-buffer → get_recent_logs 可捞。
    throw new Error('标记的表格里没读到任何渲染文本 | ' + summarizeContainer(marked) + ' | ' + describeTableSearch(marked));
  }
  const title = step.label || document.title || '数据表';
  const text = assembleRegionOutput(title, pageTexts, truncated ? truncationWarningLine(maxPages) : undefined);
  // 诊断随成功结果回传:第一数据行 outerHTML + 「下一页」候选,帮协调者核对结构/翻页。
  send({
    type: 'replay/table-data',
    index,
    text,
    label: step.label,
    firstRowHtml: firstDataRowHtml(region0),
    nextPageCandidates: debugNextPageCandidates(document),
    pickDiag: describeTablePick(marked),
    pageDiag: pageTrace.join(' | '),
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
