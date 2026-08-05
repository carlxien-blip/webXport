// 「录制当天冻死的下载地址」识别（纯函数，runner / popup / diagnose 共用）。
//
// 背景（2026-08-04 生产实证，30 天 9 条）：`api-replay.ts` 的单步分支在 `!chain.submit`
// 时**直接把录制当天抓到的 chain.final.url 原样交给 chrome.downloads**（该分支会无视
// 所有 polls）。可这类地址往往是平台一次性签发的 OSS / S3 / COS 链接，带
// `Signature=` + `Expires=<epoch>`，几分钟到几天就作废。第二天再跑，服务器直接拒：
//   - Chrome 中止下载：SERVER_FORBIDDEN
//   - 服务器返回 .html（期望 .zip）——鉴权失败页被当文件存下来
//   - 期望 .zip 但文件只有 46 字节
// 用户看到的却是「过会儿重试」「重新登录」——两条都无效，重试一万次也不会好。
//
// 本模块只做两件事：① 判断一条脚本是不是结构上注定用死地址（无 submit + final 是签名
// 地址）② 判断一次失败的报错串像不像「服务器拒了我们发出去的下载地址」。两个信号同时
// 命中才给人话，人话在前、原始报错保留在后（诊断库回查 + 站侧分类器认签名都靠原始串，
// 与 login-expiry.ts 同一套规矩）。
//
// 红线：只识别 + 提示，不改重放行为、不替用户重录。

import type { ApiChain } from './types';

/** 云存储一次性签名地址的特征参数（阿里云 OSS / AWS S3 v4 / 腾讯 COS）。
 *  命中 = 这个地址自带有效期，过期后必然 403，且**无法靠 cookie 续命**。
 *  故意不收 `token=` / `auth_key=` 这类泛参数——太宽会误伤普通业务 URL。 */
const SIGNED_URL_PARAM_RE =
  /[?&](?:Signature|Expires|OSSAccessKeyId|X-Amz-Signature|X-Amz-Credential|q-signature|q-sign-time)=/i;

/** 绝对过期时间戳。只认 `?Expires=` / `&Expires=`——前面必须是 `?` 或 `&`，
 *  这样 `X-Amz-Expires=3600` 不会被误读（它是**时长**不是时刻，当绝对时间读会算成 1970）。 */
const ABSOLUTE_EXPIRES_RE = /[?&]Expires=(\d{10,13})(?:&|$)/i;

/** URL 里的绝对有效期已经过去了 → 这地址肯定是死的。
 *  没有 Expires / 解析不出来 → false（拿不准就不判死）。 */
export function isExpiredSignedUrl(url: string, now: number = Date.now()): boolean {
  const m = (url || '').match(ABSOLUTE_EXPIRES_RE);
  if (!m) return false;
  const raw = m[1];
  const ms = raw.length >= 13 ? Number(raw) : Number(raw) * 1000;
  // 年份合理性：2001-2100，防把随机长数字当时间戳
  if (!Number.isFinite(ms) || ms < 978_307_200_000 || ms > 4_102_444_800_000) return false;
  return ms < now;
}

/** 这条链重放时会不会用「录制当天冻死的下载地址」？
 *  条件二选一都不够，必须同时成立：
 *   ① 没有 submit —— api-replay.ts 的单步分支会直接返回 chain.final.url（polls 全被无视）；
 *   ② final 是云存储签名地址 —— 带有效期，过期即死，cookie 也救不回来。
 *  只满足 ① 不算（抖店 / 小红书创作者中心那种单步 GET 靠 cookie / 页面重签，跑得好好的）；
 *  只满足 ② 也不算（有 submit 的链每次重放都会现取新地址，录制时那个根本用不上）。 */
export function chainUsesFrozenSignedUrl(chain: ApiChain): boolean {
  if (chain.submit) return false;
  const url = chain.final?.url;
  if (!url) return false;
  return SIGNED_URL_PARAM_RE.test(url);
}

/** 脚本里所有注定用死地址的链。 */
export function frozenUrlChains(script: { apiChains?: ApiChain[] }): ApiChain[] {
  return (script.apiChains ?? []).filter(chainUsesFrozenSignedUrl);
}

/** 报错串像不像「服务器拒了我们发出去的下载地址」。两条来源：
 *   ① api-replay 发出前的有效期预检（明确判定，单独一条即可）；
 *   ② 下载后的内容校验（downloads.ts checkItem）——必须「下载校验失败」+ 服务器拒绝
 *      特征同时出现，才说明「拿到了地址、也真下了、被服务器拒了」。
 *  单看 SERVER_FORBIDDEN 会误伤登录态问题，所以 runner 那边登录判定优先、且还要叠
 *  chainUsesFrozenSignedUrl 的结构信号。 */
export function looksLikeFrozenUrlFailure(rawError: string): boolean {
  const e = rawError ?? '';
  if (/录制时的下载地址已过期/.test(e)) return true;
  if (!/下载校验失败/.test(e)) return false;
  return /SERVER_FORBIDDEN|服务器返回 \.(?:html?|xml)|但文件只有 \d+ 字节/i.test(e);
}

/** 人话。给用户的唯一有效动作 = 重录，且必须**从点「生成报表」那一步开始录**——
 *  只录「点下载」正是这个 bug 的来源（创建任务那一步没被抓到）。 */
const FRIENDLY =
  '下载地址已失效：这个脚本里存的下载链接，是录制当天平台临时签发的（带有效期，几分钟到几天就作废），' +
  '现在服务器已经不认了，重试多少次都一样。' +
  '解决办法是重录一次——录的时候要从点「生成报表」那一步开始录，把「创建导出任务」那个请求也录进去，' +
  '之后每次跑才会现取新链接。（只录「点下载」就会又冻一个死地址）';

/** 命中就返回「人话在前 + 原始报错保留在后」的完整报错，否则 null（保持原样）。
 *  两个信号必须同时命中：脚本结构上注定用死地址 + 这次报错确实是服务器拒了下载地址。 */
export function detectFrozenDownloadUrl(
  script: { apiChains?: ApiChain[] },
  rawError: string
): string | null {
  if (!looksLikeFrozenUrlFailure(rawError ?? '')) return null;
  if (frozenUrlChains(script).length === 0) return null;
  return rawError?.trim() ? `${FRIENDLY}\n\n——原始报错：${rawError}` : FRIENDLY;
}

/** popup 展示层用：只看报错串（历史记录里存的是**原始**报错，没有 runner 加的人话前缀，
 *  也拿不到脚本结构）。判据保持窄——必须是「下载校验失败 + 服务器拒绝」这个组合，
 *  它只可能由 API 重放真发出去一个下载地址产生。 */
export function isFrozenUrlErrorText(rawError: string | undefined): boolean {
  const e = rawError ?? '';
  if (/下载地址已失效/.test(e)) return true; // runner 已经加过人话（MCP / 即时返回那条路）
  return looksLikeFrozenUrlFailure(e);
}
