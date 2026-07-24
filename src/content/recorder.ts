import { buildSelectorBundle } from '../shared/selector';
import { checkSafety } from '../shared/safety';
import type { ContentToBackground } from '../shared/messages';
import type { Step } from '../shared/types';

type State = 'unknown' | 'active' | 'inactive';
const BAR_HOST_ID = '__webxport_recording_bar';
const isTopFrame = window.top === window;

let state: State = 'unknown';
let buffer: Step[] = [];
let bar: RecordingBar | null = null;
let stepCount = 0;
let lastClickAt = 0;
/** 「标记数据表」一次性模式:点了浮窗的「📊 标记表格」后置 true,下一次页面点击
 *  捕获被点处所属的表容器为 read-table 步骤,然后自动退出。见 STATUS DOM 读取路线 MVP。 */
let markMode = false;

/** 从被点元素往上找一个「像数据表」的容器:antd 固定列表格优先解析到 `.ant-table` 外层
 *  wrapper(而非最近的空壳内层 `table.ant-table-fixed`);否则语义/ARIA(table/role=grid);
 *  再否则往上找第一个含 ≥2 行(tr/role=row)的祖先。找不到返回 null。 */
function findEnclosingTable(el: Element): Element | null {
  const antd = el.closest('.ant-table');
  if (antd) return antd;
  const semantic = el.closest('table, [role="grid"], [role="treegrid"]');
  if (semantic) return semantic;
  let cur: Element | null = el;
  for (let i = 0; i < 12 && cur && cur !== document.body; i++) {
    if (cur.querySelectorAll('tr, [role="row"]').length >= 2) return cur;
    cur = cur.parentElement;
  }
  return null;
}

const onClick = (e: MouseEvent) => {
  if (!e.isTrusted) return;
  const now = Date.now();
  if (now - lastClickAt < 100) return;
  lastClickAt = now;
  if (state === 'inactive') return;
  const target = e.target as Element | null;
  if (!target || target.nodeType !== Node.ELEMENT_NODE) return;
  if (target.closest(`#${BAR_HOST_ID}`)) return;

  // 「标记数据表」一次性模式:捕获被点处的表容器为 read-table 步骤,不记成普通 click,
  // 且吞掉这次点击(别让它触发排序/跳转)。
  if (markMode) {
    e.preventDefault();
    e.stopImmediatePropagation();
    markMode = false;
    const container = findEnclosingTable(target);
    if (!container) {
      bar?.flashWarning('没找到表格——请点数据表区域内任意处再试(📊 重新标记)');
      return;
    }
    handleStep({
      kind: 'read-table',
      selector: buildSelectorBundle(container),
      maxPages: 50,
      label: '数据表',
      recordedAt: Date.now(),
      frameUrl: location.href,
    });
    bar?.flashWarning('✅ 已标记数据表(重放时读它 → CSV,经典页码翻页最多 20 页)');
    return;
  }

  // Step is still recorded — we don't drop it. But warn the user NOW that
  // safety.ts will reject this on replay, so they can rethink the workflow
  // before they save (e.g. record around the dangerous button instead).
  //
  // textContent grabs ALL descendant text — clicking <body> would dump
  // the entire page in. Cap at 2KB; dangerous keywords are short and
  // typically appear within the first few hundred chars of a button.
  const text = (target.textContent ?? '').slice(0, 2000);
  const safety = checkSafety(text);
  if (!safety.safe && safety.matched) {
    bar?.flashWarning(`⚠️ 录到敏感操作「${safety.matched}」— 重放时会被拒绝。建议改流程绕开。`);
  }
  handleStep({
    kind: 'click',
    selector: buildSelectorBundle(target),
    recordedAt: Date.now(),
    frameUrl: location.href,
  });
};

const onChange = (e: Event) => {
  if (!e.isTrusted) return;
  if (state === 'inactive') return;
  const target = e.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) {
    return;
  }
  if ((target as Element).closest(`#${BAR_HOST_ID}`)) return;
  if (target instanceof HTMLInputElement && (target.type === 'password' || target.type === 'hidden')) {
    return;
  }
  // Radio/checkbox/select fire `change` as a side effect of the click we already
  // captured. Replaying the click reproduces the same change, so skip these.
  if (Date.now() - lastClickAt < 200) return;
  handleStep({
    kind: 'input',
    selector: buildSelectorBundle(target),
    value: target.value,
    recordedAt: Date.now(),
    frameUrl: location.href,
  });
};

function handleStep(step: Step) {
  if (state === 'active') {
    emit(step);
    stepCount++;
    bar?.setStepCount(stepCount);
  } else {
    buffer.push(step);
  }
}

function emit(step: Step) {
  const msg: ContentToBackground = { type: 'rec/step', step };
  chrome.runtime.sendMessage(msg).catch(() => {});
}

declare global {
  interface Window {
    __webxport_listeners_attached__?: boolean;
  }
}

if (!window.__webxport_listeners_attached__) {
  window.__webxport_listeners_attached__ = true;
  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
}

export function startRecording(name: string, initialStepCount: number): void {
  state = 'active';
  stepCount = initialStepCount;
  for (const step of buffer) {
    emit(step);
    stepCount++;
  }
  buffer = [];
  if (isTopFrame) {
    if (!bar) bar = createRecordingBar(name, stepCount);
    else bar.setStepCount(stepCount);
  }
}

export function setBarStepCount(count: number): void {
  if (!isTopFrame || !bar) return;
  stepCount = count;
  bar.setStepCount(count);
}

export function stopRecording(): void {
  state = 'inactive';
  buffer = [];
  stepCount = 0;
  if (bar) {
    bar.remove();
    bar = null;
  }
}

interface RecordingBar {
  setStepCount(n: number): void;
  flashWarning(msg: string): void;
  remove(): void;
}

function createRecordingBar(name: string, initialCount: number): RecordingBar {
  const existing = document.getElementById(BAR_HOST_ID);
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = BAR_HOST_ID;
  host.style.cssText =
    'all: initial; position: fixed; bottom: 24px; right: 24px; z-index: 2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });

  shadow.innerHTML = `
    <style>
      .bar {
        background: rgba(245, 158, 11, 0.96);
        color: white;
        padding: 10px 14px;
        border-radius: 10px;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
        font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif;
        font-size: 13px;
        display: flex;
        align-items: center;
        gap: 10px;
        user-select: none;
        cursor: move;
        touch-action: none;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #ef4444;
        animation: pulse 1.4s ease-in-out infinite;
      }
      @keyframes pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.4; transform: scale(0.85); }
      }
      .label { display: flex; flex-direction: column; line-height: 1.25; }
      .name { font-weight: 600; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .count { font-size: 11px; opacity: 0.9; }
      .warning {
        font-size: 11px;
        margin-top: 4px;
        padding: 4px 8px;
        background: rgba(239, 68, 68, 0.95);
        color: white;
        border-radius: 6px;
        max-width: 280px;
        line-height: 1.3;
      }
      button {
        background: rgba(255, 255, 255, 0.22);
        border: 0;
        color: white;
        padding: 5px 10px;
        border-radius: 6px;
        cursor: pointer;
        font-size: 12px;
        font-family: inherit;
        transition: background 0.15s;
      }
      button:hover { background: rgba(255, 255, 255, 0.36); }
      button.cancel { background: rgba(0, 0, 0, 0.18); }
      button.cancel:hover { background: rgba(0, 0, 0, 0.32); }
    </style>
    <div class="bar">
      <div class="dot"></div>
      <div class="label">
        <div class="name"></div>
        <div class="count"></div>
        <div class="warning" hidden></div>
      </div>
      <button class="marktable">📊 标记表格</button>
      <button class="finish">完成</button>
      <button class="cancel">取消</button>
    </div>
  `;

  const nameEl = shadow.querySelector('.name')!;
  nameEl.textContent = name;
  const countEl = shadow.querySelector('.count')!;
  countEl.textContent = `${initialCount} 步`;
  const warnEl = shadow.querySelector('.warning') as HTMLElement;
  let warnTimer: number | null = null;

  shadow.querySelector('.finish')!.addEventListener('click', () => {
    host.remove();
    bar = null;
    chrome.runtime.sendMessage({ type: 'rec/end' }).catch(() => {});
  });
  shadow.querySelector('.cancel')!.addEventListener('click', () => {
    host.remove();
    bar = null;
    chrome.runtime.sendMessage({ type: 'rec/cancel' }).catch(() => {});
  });
  shadow.querySelector('.marktable')!.addEventListener('click', () => {
    markMode = true;
    bar?.flashWarning('👉 现在点一下你要读取的数据表(表格区域内任意处)');
  });

  document.documentElement.appendChild(host);

  // 浮窗可拖动——常挡住页面右下角的下载/导出按钮。拖动走 pointer 事件，录制器只听
  // click/change 且过滤掉本浮窗（#BAR_HOST_ID），所以拖动永远不会被录进步骤。
  const barEl = shadow.querySelector('.bar') as HTMLElement;
  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;
  barEl.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button')) return; // 按钮不触发拖动
    e.preventDefault();
    const rect = host.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    // 录制时默认 bottom/right 定位；开始拖动就切成 left/top 好自由摆放
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    dragging = true;
    barEl.setPointerCapture(e.pointerId);
  });
  barEl.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const x = Math.min(Math.max(0, e.clientX - offsetX), window.innerWidth - host.offsetWidth);
    const y = Math.min(Math.max(0, e.clientY - offsetY), window.innerHeight - host.offsetHeight);
    host.style.left = `${x}px`;
    host.style.top = `${y}px`;
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    try { barEl.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };
  barEl.addEventListener('pointerup', endDrag);
  barEl.addEventListener('pointercancel', endDrag);

  return {
    setStepCount(n: number) {
      countEl.textContent = `${n} 步`;
    },
    flashWarning(msg: string) {
      warnEl.textContent = msg;
      warnEl.hidden = false;
      if (warnTimer !== null) clearTimeout(warnTimer);
      warnTimer = self.setTimeout(() => {
        warnEl.hidden = true;
        warnTimer = null;
      }, 5000);
    },
    remove() {
      if (warnTimer !== null) clearTimeout(warnTimer);
      host.remove();
    },
  };
}
