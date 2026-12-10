import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { isFrozenUrlErrorText } from '../src/shared/frozen-url';

// Exercise the popup's actual formatter without mounting its networked React app.
const app = readFileSync(new URL('../src/popup/App.tsx', import.meta.url), 'utf8');
const start = app.indexOf('function humanizeError(');
const source = app.slice(start, app.indexOf('\n}', start) + 2);
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const humanize = new Function('isFrozenUrlErrorText', `${js}; return humanizeError;`)(isFrozenUrlErrorText) as (raw: string) => string;

describe('导出保护原因在界面上不能被通用错误覆盖', () => {
  it('指定日期失败不能被原始 403 翻译成只有重新登录的提示', () => {
    const text = humanize('未能按请求的日期导出，已停止，未改用页面默认日期。原始错误：submit HTTP 403');
    expect(text).toBe('未能按请求的日期导出，已停止，未改用页面默认日期。');
  });

  it('指定日期失败不能被原始菜单超时改成要求用户重录', () => {
    const text = humanize('未能按请求的日期导出，已停止，未改用页面默认日期。原始错误：超时未找到元素');
    expect(text).toContain('已停止');
    expect(text).not.toContain('重新录');
  });

  it('点击回退无下载时显示先检查已有任务，不能误导用户重复提交', () => {
    const text = humanize('API replay: submit HTTP 403; click fallback: 未下载到文件，不能确认导出完成。请先查看平台的下载任务是否已生成，避免重复提交。');
    expect(text).toMatch(/^未下载到文件/);
    expect(text).toContain('避免重复提交');
  });

  it('不支持的参数名保留，用户能知道要纠正哪个参数', () => {
    const error = '这条脚本不支持日期参数：start_date。已停止导出，未使用默认日期。';
    expect(humanize(error)).toBe(error);
  });
});
