/** True if a step recorded in frame `stepFrameUrl` should run in the current frame `currentUrl`.
 *
 *  Two-tier match：
 *  1. 严格：origin + 完整 pathname 相等（绝大多数页面）。
 *  2. 宽容：origin 相等 + pathname **数字段被通配后**相等。覆盖一类常见 SPA
 *     场景——后台导出/任务页 path 里嵌着任务 ID / 时间戳 / 自增序号
 *     （比如天猫 GEI `/gei/export/task/GEI@xxx@260601122225@4100`）。这种 ID 每次
 *     生成都变，录制时的 path 跟 replay 时的 path 永远对不上。把长串数字
 *     （≥6 位）替换成 `*` 再比，刚好挡住 task id 但放过版本号 / 页码这类 1-3
 *     位短数字（避免 /page/2 错配 /page/3）。
 *
 *  没有 host-only 兜底——同 origin 多 iframe 时会随机命中错的，blast radius
 *  比"报错让用户重录"大得多。 */
export function frameMatches(stepFrameUrl: string | undefined, currentUrl: string): boolean {
  if (!stepFrameUrl) return true;
  try {
    const a = new URL(stepFrameUrl);
    const b = new URL(currentUrl);
    if (a.origin !== b.origin) return false;
    if (a.pathname === b.pathname) return true;
    return normalizeDynamic(a.pathname) === normalizeDynamic(b.pathname);
  } catch {
    return stepFrameUrl === currentUrl;
  }
}

/** Replace any run of ≥6 digits with `*`. ≥6 catches yyMMddHHmm / unix epoch /
 *  long sequence ids without touching short numbers like page indices. */
function normalizeDynamic(pathname: string): string {
  return pathname.replace(/\d{6,}/g, '*');
}
