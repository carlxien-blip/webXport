// 登录态过期识别（纯函数，background/runner 在导出失败后调用）。
//
// 背景：阿里系登录掉了时原始报错是「submit HTTP 403 / 超时未找到元素」这种天书，
// 用户会误以为是 bug（2026-07 alimama 报错潮里就有这种）。两个信号任一命中即判定登录过期：
//   1. 失败时 tab 停在登录页（alimama 403 后跳 #!/login/index、或跳 login.taobao.com 等）
//   2. 错误串里平台自己回的「未登录」类文本（如 sycm code 5810 "You must login system first"）
// 命中就返回「人话在前 + 原始报错保留在后」的完整报错，否则 null（保持原样）。
// 为什么不整体替换：① 原始报错（HTTP 状态/selector/失败步骤）要进诊断库，误判时得能回查；
// ② 站侧分类器靠原始串认签名。
// 红线：webXport 只识别 + 提示，绝不替用户登录。

const LOGIN_URL_RE =
  /[#/]login(?:[/?]|$)|\b(?:login|passport|auth)\.(?:taobao|tmall|alibaba|alimama|alipay|jd|1688)\.com|sec\.taobao\.com/i;
const LOGIN_MSG_RE =
  /you must login|must login system|not logged ?in|login required|need login|未登录|尚未登录|请登录|请先登录|请重新登录|登录已?过期|登录失效|登录信息.*失效/i;

export function detectLoginExpiry(
  rawError: string,
  tabUrl: string | undefined,
  targetUrl: string
): string | null {
  const hit = (tabUrl != null && LOGIN_URL_RE.test(tabUrl)) || LOGIN_MSG_RE.test(rawError);
  if (!hit) return null;
  let host = '';
  try {
    host = new URL(targetUrl).hostname;
  } catch {
    /* leave empty */
  }
  const friendly =
    `登录已过期：这个 Chrome 的「${host || '该平台'}」登录态失效了，导出停在了登录页。` +
    `请在本 Chrome 打开该平台重新登录，再跑一次即可。` +
    `（webXport 复用你已有的登录态、不会替你登录）`;
  return rawError.trim() ? `${friendly}\n\n——原始报错：${rawError}` : friendly;
}
