/** 下载子目录配置的清洗（downloads.ts 落盘用 + popup 展示用，同一份，显示≠实际的坑就堵死了）。 */

export const DEFAULT_ROOT_FOLDER = 'webxport';

/** 把用户填的下载位置清洗成 chrome.downloads 能接受的**下载目录内相对路径**。
 *  🔴 chrome.downloads API 的硬边界：suggest()/download() 的 filename 只能是
 *  Chrome「下载内容位置」里面的相对路径——绝对路径、`..` 越界一律非法（会整个
 *  下载报错）。所以这里只做子目录：按 / 和 \ 切段，每段去掉非法字符，丢掉
 *  空段 / `.` / `..`，剩不下东西就回默认 "webxport"（= 不配置行为零变化）。 */
export function sanitizeDownloadRoot(raw: string | undefined): string {
  const segs = (raw ?? '')
    .split(/[/\\]+/)
    .map((s) => s.replace(/[:*?"<>|]/g, '_').trim())
    .filter((s) => s !== '' && s !== '.' && s !== '..');
  return segs.join('/') || DEFAULT_ROOT_FOLDER;
}
