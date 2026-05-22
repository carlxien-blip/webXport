// MAIN-world inject：monkey-patch window.fetch + XMLHttpRequest 截响应体。
// chrome.webRequest 永远拿不到响应体（Chrome 硬限制），只能从页面 JS 拦。
//
// 设计：
//  - 永远注入（document_start，所有 frame），免得错过首个 fetch
//  - 默认不处理：用 window.__webxport_recording 标志门控
//  - 录制开始时 ISOLATED 内容脚本 postMessage({tag:'webxport/recording-state', active:true})
//    → 这里翻 flag → 开始把响应体回抛到 ISOLATED
//  - 不录制时只多一次 if 判断，零拷贝零网络 IO
//
// 注意：这文件不能 import 任何东西（要在 MAIN world 跑，没法访问扩展 module）。

const MESSAGE_TAG_RESPONSE = 'webxport/fetch-response';
const MESSAGE_TAG_RECORDING_STATE = 'webxport/recording-state';
const MAX_BODY_BYTES = 16 * 1024;

interface InterceptedPayload {
  tag: typeof MESSAGE_TAG_RESPONSE;
  url: string;
  method: string;
  startedAt: number;
  status: number;
  contentType: string | null;
  bodyText?: string;
  bodyTruncated?: boolean;
  bodyOmitted?: 'binary' | 'too-large' | 'error';
}

interface RecordingStateMsg {
  tag: typeof MESSAGE_TAG_RECORDING_STATE;
  active: boolean;
}

declare global {
  interface Window {
    __webxport_intercepted?: boolean;
    __webxport_recording?: boolean;
  }
}

(function installFetchInterceptor(): void {
  if (window.__webxport_intercepted) return;
  window.__webxport_intercepted = true;
  // 关键：不要无条件设成 false——background 在 chrome.tabs.onCreated 里抢先把
  // child tab 的 flag 预设成 true（亚马逊/Shopee/拼多多 弹新 tab 下载场景），
  // 然后 content_script 在 document_start 跑到这里，如果我们盲目重置，那一波
  // child tab 的响应体全部丢。
  if (window.__webxport_recording === undefined) window.__webxport_recording = false;

  // ISOLATED 内容脚本翻 flag 的消息——必须 source === window 且 origin 是自己
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window) return;
    const d = e.data as RecordingStateMsg | undefined;
    if (!d || d.tag !== MESSAGE_TAG_RECORDING_STATE) return;
    window.__webxport_recording = !!d.active;
  });

  installFetchHook();
  installXhrHook();
})();

function installFetchHook(): void {
  const origFetch = window.fetch.bind(window);
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const recording = window.__webxport_recording;
    const startedAt = recording ? Date.now() : 0;
    const resp = await origFetch(input, init);
    if (!recording) return resp;

    let url: string;
    let method: string;
    if (typeof input === 'string') {
      url = input;
      method = init?.method ?? 'GET';
    } else if (input instanceof Request) {
      url = input.url;
      method = init?.method ?? input.method ?? 'GET';
    } else {
      url = String(input);
      method = init?.method ?? 'GET';
    }
    // 关键：normalize 成绝对 URL。webRequest 在 background 抓到的永远是绝对 URL；
    // 页面调 fetch('/api/foo') 时这里拿到的是相对路径——不归一化的话 attachResponseBody
    // 按 url 精确匹配永远命不中，整张 _debugPosts resp 都是空的就是这个 bug。
    try {
      url = new URL(url, location.href).href;
    } catch {
      // 极少数 input 不是合法 URL 时让它原样，匹配不上就算了
    }
    captureFromResponse(resp, url, method, startedAt);
    return resp;
  };
}

function captureFromResponse(resp: Response, url: string, method: string, startedAt: number): void {
  if (!shouldCapture(url)) return;
  const status = resp.status;
  const contentType = resp.headers.get('content-type');
  const payload: InterceptedPayload = {
    tag: MESSAGE_TAG_RESPONSE,
    url,
    method,
    startedAt,
    status,
    contentType,
  };
  if (isBinaryContentType(contentType)) {
    payload.bodyOmitted = 'binary';
    post(payload);
    return;
  }
  resp
    .clone()
    .text()
    .then((text) => {
      if (text.length > MAX_BODY_BYTES) {
        payload.bodyText = text.slice(0, MAX_BODY_BYTES);
        payload.bodyTruncated = true;
      } else {
        payload.bodyText = text;
      }
      post(payload);
    })
    .catch(() => {
      payload.bodyOmitted = 'error';
      post(payload);
    });
}

function installXhrHook(): void {
  const origSend = XMLHttpRequest.prototype.send;
  const origOpen = XMLHttpRequest.prototype.open;
  const META = new WeakMap<XMLHttpRequest, { url: string; method: string; startedAt: number }>();

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    let normalized = String(url);
    try {
      normalized = new URL(normalized, location.href).href;
    } catch {}
    META.set(this, { url: normalized, method, startedAt: 0 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (origOpen as any).call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const recording = window.__webxport_recording;
    const meta = META.get(this);
    if (recording && meta) meta.startedAt = Date.now();
    if (recording) {
      this.addEventListener('loadend', () => {
        const m = META.get(this);
        if (!m) return;
        if (!shouldCapture(m.url)) return;
        const status = this.status;
        const contentType = this.getResponseHeader('content-type');
        const payload: InterceptedPayload = {
          tag: MESSAGE_TAG_RESPONSE,
          url: m.url,
          method: m.method,
          startedAt: m.startedAt,
          status,
          contentType,
        };
        if (isBinaryContentType(contentType)) {
          payload.bodyOmitted = 'binary';
        } else {
          try {
            const rt = this.responseType;
            if (rt === '' || rt === 'text') {
              const text = this.responseText ?? '';
              if (text.length > MAX_BODY_BYTES) {
                payload.bodyText = text.slice(0, MAX_BODY_BYTES);
                payload.bodyTruncated = true;
              } else {
                payload.bodyText = text;
              }
            } else if (rt === 'json' && this.response) {
              const text = JSON.stringify(this.response);
              if (text.length > MAX_BODY_BYTES) {
                payload.bodyText = text.slice(0, MAX_BODY_BYTES);
                payload.bodyTruncated = true;
              } else {
                payload.bodyText = text;
              }
            } else {
              payload.bodyOmitted = 'binary';
            }
          } catch {
            payload.bodyOmitted = 'error';
          }
        }
        post(payload);
      });
    }
    return origSend.call(this, body as Document | XMLHttpRequestBodyInit | null);
  };
}

function shouldCapture(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('chrome-extension://')) return false;
  if (url.startsWith('data:')) return false;
  if (url.startsWith('blob:')) return false;
  return true;
}

function isBinaryContentType(ct: string | null): boolean {
  if (!ct) return false;
  const lower = ct.toLowerCase();
  if (lower.startsWith('image/')) return true;
  if (lower.startsWith('audio/')) return true;
  if (lower.startsWith('video/')) return true;
  if (lower.startsWith('font/')) return true;
  if (lower.includes('octet-stream')) return true;
  if (lower.includes('vnd.openxmlformats')) return true;
  if (lower.includes('vnd.ms-excel')) return true;
  if (lower.includes('application/zip')) return true;
  if (lower.includes('application/pdf')) return true;
  return false;
}

function post(payload: InterceptedPayload): void {
  try {
    window.postMessage(payload, window.location.origin);
  } catch {
    // 静默
  }
}

export {}; // make TS treat as module
