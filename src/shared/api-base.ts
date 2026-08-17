// webxport-site 后端地址。**所有模块从这里 import**，不要散落硬编码：
// 域名过审 / 切 HTTPS / 换机器时只改这一处。

// 2026-05-31 ICP 备案通过——从 IP 切到正式域名 + HTTPS。
// 旧版本（0.3.1 / 0.3.2）仍指向 IP，服务器同时保留 IP:8080 + 域名两个入口
// 工作不会断。新版本（0.3.3+）一律走域名 + HTTPS。
export const API_BASE = 'https://webxport.cn';

/** 自动更新 zip 链接白名单。downloadUrl 流经 update-check 落库 → popup 交给
 *  chrome.downloads.download；任何一环被污染（服务器被入侵 / storage.local 被
 *  另一恶意扩展写脏 / 未来 CDN 换源）都可能把任意文件塞给用户。HTTPS 挡 MITM，
 *  这条正则是 defense-in-depth：只放行 webxport.cn 自家域名 + 标准版本号 zip。 */
export const ALLOWED_DOWNLOAD_URL = /^https:\/\/(www\.)?webxport\.cn\/webxport-\d+\.\d+\.\d+\.zip$/;

/** 常用页面 URL 拼好备用 */
export const URLS = {
  site: API_BASE,
  login: `${API_BASE}/extension-login`,
  dashboard: `${API_BASE}/dashboard`,
  setup: `${API_BASE}/setup`,
  /** 开通页（加微信 QR + 流程）。0.3.5 起取代旧的 /upgrade。
   *  价格文案别写在这儿——唯一家是 shared/pricing.ts。 */
  purchase: `${API_BASE}/purchase`,
  aiGuide: `${API_BASE}/ai-guide`,
  howToRecord: `${API_BASE}/how-to-record`,
  versionJson: `${API_BASE}/extension-version.json`,
};
