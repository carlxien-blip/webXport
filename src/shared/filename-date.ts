// 从下载文件名里抠业务日期。归档逻辑用——不能用 new Date() 当日期标签，
// 否则拉昨天 / 上周的数据时归档名会写成今天的，跨日触发或时区切换时也会错。
// 放 shared/ 是为了让单元测试能跑（downloads.ts 跟 chrome API 强耦合不好测）。

export interface DateRange {
  begin: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD（单日时 begin === end）
}

/** 优先 YYYY_MM_DD / YYYY-MM-DD，其次 YYYYMMDD（独立 8 位，前后不连数字 → 避开长 ID）。
 *  年份合理性 2020-2030（业务真实使用范围）；月日基本合规检查避开 2026-13-45 这种。
 *  抠不到返回 null，调用方退到 "今天"。 */
export function extractBusinessDateRange(filename: string): DateRange | null {
  const dates: string[] = [];
  for (const m of filename.matchAll(/(\d{4})[_-](\d{2})[_-](\d{2})/g)) {
    if (!isPlausibleDate(m[1], m[2], m[3])) continue;
    dates.push(`${m[1]}-${m[2]}-${m[3]}`);
  }
  if (dates.length === 0) {
    for (const m of filename.matchAll(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g)) {
      if (!isPlausibleDate(m[1], m[2], m[3])) continue;
      dates.push(`${m[1]}-${m[2]}-${m[3]}`);
    }
  }
  if (dates.length === 0) return null;
  return { begin: dates[0], end: dates[dates.length - 1] };
}

function isPlausibleDate(y: string, m: string, d: string): boolean {
  const year = parseInt(y, 10);
  const month = parseInt(m, 10);
  const day = parseInt(d, 10);
  if (year < 2020 || year > 2030) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  return true;
}
