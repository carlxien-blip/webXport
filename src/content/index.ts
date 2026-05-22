import { startRecording, stopRecording, setBarStepCount } from './recorder';
import { replay, isReplayActive, abortReplay } from './replayer';
import { frameMatches } from '../shared/frame';
import type { BackgroundToContent, ContentToBackground, StateQueryReply } from '../shared/messages';

declare global {
  interface Window {
    __webxport_content_initialized__?: boolean;
  }
}

function refreshState(): void {
  const queryMsg: ContentToBackground = { type: 'state/query' };
  chrome.runtime
    .sendMessage(queryMsg)
    .then((reply: StateQueryReply | undefined) => {
      if (!reply) {
        stopRecording();
        return;
      }
      if (reply.recording) {
        startRecording(reply.recording.name, reply.recording.stepCount);
        // Page reload mid-recording / child tab 首次加载：MAIN-world flag 没人翻过来，
        // 必须在 refreshState 看到 recording=true 时再确认一次，不然 fetch-interceptor
        // 拿不到响应体。
        setRecordingFlagInMainWorld(true);
      } else {
        stopRecording();
        setRecordingFlagInMainWorld(false);
      }

      if (reply.replay && !isReplayActive()) {
        const step = reply.replay.script.steps[reply.replay.fromIndex];
        const stepFrameUrl = step && 'frameUrl' in step ? step.frameUrl : undefined;
        if (frameMatches(stepFrameUrl, location.href)) {
          kickoffReplay(reply.replay.script, reply.replay.fromIndex);
        }
      }
    })
    .catch((e) => {
      console.log('[webxport content] state/query failed:', (e as Error).message);
      stopRecording();
    });
}

function kickoffReplay(script: import('../shared/types').Script, fromIndex: number): void {
  replay(script, fromIndex).catch((e) => {
    chrome.runtime
      .sendMessage({ type: 'replay/step-failed', index: fromIndex, error: (e as Error).message })
      .catch(() => {});
  });
}

function setRecordingFlagInMainWorld(active: boolean): void {
  // 翻 MAIN-world fetch-interceptor 的录制 flag。MAIN 和 ISOLATED 共享 DOM 但
  // 不共享 JS，所以靠 window.postMessage 跨 world 通信。
  try {
    window.postMessage({ tag: 'webxport/recording-state', active }, window.location.origin);
  } catch {
    // 部分 about: / chrome: 页面 postMessage 会抛——静默
  }
}

function handleBackgroundMessage(
  msg: BackgroundToContent,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: { ok: boolean }) => void,
): boolean {
  switch (msg.type) {
    case 'rec/start':
      startRecording(msg.name, msg.stepCount);
      setRecordingFlagInMainWorld(true);
      sendResponse({ ok: true });
      return false;
    case 'rec/stop':
      stopRecording();
      setRecordingFlagInMainWorld(false);
      sendResponse({ ok: true });
      return false;
    case 'rec/step-count':
      setBarStepCount(msg.count);
      sendResponse({ ok: true });
      return false;
    case 'replay/start':
      console.log('[webxport content] received replay/start, fromIndex:', msg.fromIndex);
      if (!isReplayActive()) {
        kickoffReplay(msg.script, msg.fromIndex);
      } else {
        console.log('[webxport content] replay already active, ignoring');
      }
      sendResponse({ ok: true });
      return false;
    case 'replay/abort':
      abortReplay();
      sendResponse({ ok: true });
      return false;
  }
  return false;
}

// Module can re-execute when chrome.scripting.executeScript injects content_scripts
// as a fallback for unreliable manifest auto-injection (e.g. heavy SPAs). Guard
// top-level side effects so listeners and onMessage handlers don't accumulate.
if (!window.__webxport_content_initialized__) {
  window.__webxport_content_initialized__ = true;
  document.addEventListener('__webxport_refresh_state__', refreshState);
  document.addEventListener('__webxport_abort_replay__', () => abortReplay());
  chrome.runtime.onMessage.addListener(handleBackgroundMessage);

  // 监听 MAIN-world fetch-interceptor 抛回来的响应体，转给 background 让它挂到
  // 对应 CapturedRequest 上。只在 e.source === window 时接受（防外部网页冒充）。
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window) return;
    const d = e.data as { tag?: string } | undefined;
    if (!d || d.tag !== 'webxport/fetch-response') return;
    const msg: ContentToBackground = {
      type: 'rec/response-body',
      url: (d as { url: string }).url,
      method: (d as { method: string }).method,
      startedAt: (d as { startedAt: number }).startedAt,
      status: (d as { status: number }).status,
      contentType: (d as { contentType: string | null }).contentType,
      bodyText: (d as { bodyText?: string }).bodyText,
      bodyTruncated: (d as { bodyTruncated?: boolean }).bodyTruncated,
      bodyOmitted: (d as { bodyOmitted?: 'binary' | 'too-large' | 'error' }).bodyOmitted,
    };
    chrome.runtime.sendMessage(msg).catch(() => {});
  });
}
refreshState();
