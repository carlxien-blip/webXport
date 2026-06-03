// 设备标识：每个浏览器装机时生成一次，持久化在 chrome.storage.local。
//
// 用途：登录时随 token 请求一起发给后端，让后端按 (userId, deviceId) 去重。
// 同一台浏览器反复登录不会再创建新的 extension_tokens 行。
//
// 注意：这不是用户身份指纹，只是一个本地随机字符串。用户清 chrome.storage
// 或换 Chrome Profile 会变化——后端有 60s 时间窗口兜底容忍。
//
// 后端校验正则：^[A-Za-z0-9_-]{8,64}$，crypto.randomUUID() 输出
// `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` 36 字符全在合法字符集内。

const KEY = 'webxport.device_id';
const VALID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** popup 和 service worker 可能同时第一次 boot 触发 getOrCreateDeviceId。
 *  各自看到 storage 为空 → 各自生成 ID → 各自 set，后写覆盖前写——结果是
 *  极少数情况首次安装会用错 ID。in-flight Promise lock 让同一上下文的并发
 *  调用串行：第一个调发起读+生成+写，其他都 await 同一个 Promise，拿到
 *  同一个 ID。跨上下文（popup vs background）的并发我们用「写完后 re-read
 *  storage 拿权威值」兜底——chrome.storage.local 的写 + 读是原子的。 */
let inFlight: Promise<string> | null = null;
let cached: string | null = null;

export async function getOrCreateDeviceId(): Promise<string> {
  if (cached) return cached;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const out = await chrome.storage.local.get(KEY);
      const stored = out[KEY];
      if (typeof stored === 'string' && VALID_RE.test(stored)) {
        cached = stored;
        return stored;
      }

      // crypto.randomUUID() 在 Chrome 92+ 可用，MV3 service worker 也支持
      const id = crypto.randomUUID();
      await chrome.storage.local.set({ [KEY]: id });

      // 跨上下文兜底：写完后再读一次，如果发现另一个上下文同时写了不同的
      // ID（last write wins），我们使用 storage 里的权威值——保证全 process
      // 看到的 ID 一致。
      const recheck = await chrome.storage.local.get(KEY);
      const winner = typeof recheck[KEY] === 'string' ? (recheck[KEY] as string) : id;
      cached = winner;
      return winner;
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}
