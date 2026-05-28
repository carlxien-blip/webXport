// webxport-site 后端地址。**所有模块从这里 import**，不要散落硬编码：
// 域名过审 / 切 HTTPS / 换机器时只改这一处。

export const API_BASE = 'http://39.105.33.77:8080';

/** 常用页面 URL 拼好备用 */
export const URLS = {
  site: API_BASE,
  login: `${API_BASE}/extension-login`,
  dashboard: `${API_BASE}/dashboard`,
  setup: `${API_BASE}/setup`,
  upgrade: `${API_BASE}/upgrade`,
  aiGuide: `${API_BASE}/ai-guide`,
  versionJson: `${API_BASE}/extension-version.json`,
};
