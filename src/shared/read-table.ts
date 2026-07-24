// 「读取页面数据」(read-table / DOM 读取)脚本的身份判别——popup 卡片文案、诊断卡都靠它
// 把读表脚本和下载脚本分开:读表脚本说"读取"不说"导出/下载",失败引导自救重标,
// 且不套"没捕获下载链路/重录走到下载"那套下载录制警告(它本就无需下载链路)。

import type { Script, RunResult } from './types';

/** 这条脚本是不是读表脚本(录制时标了数据表 → 含 read-table step)。 */
export function isReadTableScript(script: Script): boolean {
  return (script.steps ?? []).some((s) => s.kind === 'read-table');
}

/** 从一次 run 判断是不是读表脚本跑的:成功产 .txt(渲染文本)/ 失败错误串是读表专属。
 *  (run 不带 script,所以从产物/错误反推——不误伤下载脚本。) */
export function isReadTableRun(run: RunResult): boolean {
  if (run.status === 'success') return run.downloadedFiles.some((f) => /\.txt$/i.test(f));
  return /标记的表格|没读到任何渲染文本/.test(run.error ?? '');
}
