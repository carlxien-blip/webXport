// 守门测试：检测 url-extractor.ts（单测用）和 api-replay.ts 里 inTabReplay 函数体
// 内 inline 的同名 helpers 之间的「漂移」。
//
// 背景：因为 chrome.scripting.executeScript 只序列化函数源码，url 提取逻辑必须
// **字面复制**到 inTabReplay 体内（详见 src/background/api-replay.ts 顶部注释）。
// 现状是两份代码。如果有人改了一份忘了另一份，单测全过，prod 会再次崩。
//
// 这个测试不去 parse AST，而是从两份代码里提取**关键魔法值**（被识别为可下载
// URL 的扩展名、CDN 域名匹配、签名参数清单、taskId 字段名清单）并断言它们一致。
// 实战中绝大多数漂移就是「加一个新的扩展名 / CDN / id 字段」——这个粒度够用。
//
// 如果以后真的需要更严苛的对比，可以扩到 AST diff，但优先级别太低。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', 'src', 'background');
const apiReplaySrc = readFileSync(join(ROOT, 'api-replay.ts'), 'utf8');
const urlExtractorSrc = readFileSync(join(ROOT, 'url-extractor.ts'), 'utf8');

/** 把源码里所有 /xxx/ 风格的 regex literal 抠出来（去掉 flags），按出现顺序返回。 */
function extractRegexLiterals(src: string): string[] {
  // 简化版：匹配 `/...../i` 这种形式。避开正则里的 escape，按行扫并提取。
  const out: string[] = [];
  const re = /\/((?:\\.|[^/\\\n])+)\/[gimsuy]*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  return out;
}

/** 把源码里所有 `['a', 'b', ...]` 风格的字符串数组字面量抠出来，每个 entry 一行。 */
function extractStringArrays(src: string): string[][] {
  const out: string[][] = [];
  // 匹配带引号的字符串列表（含单/双引号）；只取数组里全是字符串字面量的那些
  const re = /\[\s*((?:['"][^'"]+['"][\s,]*)+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const items = Array.from(m[1].matchAll(/['"]([^'"]+)['"]/g)).map(x => x[1]);
    if (items.length > 0) out.push(items);
  }
  return out;
}

describe('url-extractor 与 inTabReplay inline 漂移检查', () => {
  it('关键 URL 识别 regex 应在两份代码里都存在', () => {
    const apiRegexes = new Set(extractRegexLiterals(apiReplaySrc));
    const extRegexes = extractRegexLiterals(urlExtractorSrc);

    // 这些是 url-extractor 的核心识别 regex——都必须在 api-replay.ts 里也能找到
    const mustHave = [
      '^https?:\\/\\/',                                  // 绝对 URL 探测
      '\\.(xlsx?|csv|pdf|zip|docx?)(\\?|$)',             // 文件扩展名
      '\\.(oss|cos|s3|cloudfront|qcloud|amazonaws|cdn)\\.', // CDN 域名
      '[?&](Signature|Expires|sign|signature)=',          // 签名参数
    ];
    for (const pattern of mustHave) {
      expect(
        extRegexes.includes(pattern),
        `url-extractor.ts 缺这个 regex: /${pattern}/——它是这个检查的前提，是不是被改了？`
      ).toBe(true);
      expect(
        apiRegexes.has(pattern),
        [
          `inTabReplay (api-replay.ts) 里缺这个 regex: /${pattern}/`,
          'url-extractor.ts 改了但 inTabReplay 没跟着改——prod 行为会漂移。',
          '修法：把那条 regex 同步复制到 src/background/api-replay.ts 的 findDownloadableUrl 里。',
        ].join('\n')
      ).toBe(true);
    }
  });

  it('taskId 候选字段名清单两边一致', () => {
    // url-extractor.ts 里 isListyResponse 用的 id 字段清单
    const expected = ['id', 'task_id', 'taskId', 'report_id', 'reportId', 'job_id', 'jobId', 'export_id', 'exportId'];

    function findMatchingArray(src: string): string[] | null {
      for (const arr of extractStringArrays(src)) {
        if (arr.length === expected.length && expected.every(e => arr.includes(e))) return arr;
      }
      return null;
    }

    const extArr = findMatchingArray(urlExtractorSrc);
    const apiArr = findMatchingArray(apiReplaySrc);

    expect(extArr, 'url-extractor.ts 里找不到预期的 taskId 字段清单——它的形态被改了？同步更新本测试期望值').not.toBe(null);
    expect(apiArr, [
      'inTabReplay (api-replay.ts) 里 isListyResponse 的 taskId 字段清单和 url-extractor.ts 不一致。',
      `期望含: ${expected.join(', ')}`,
      '修法：把 url-extractor.ts 的清单复制到 api-replay.ts 的 isListyResponse 里。',
    ].join('\n')).not.toBe(null);
  });
});

describe('isDuplicateTaskError 镜像漂移检查', () => {
  it('3001 判定的魔法值（bizErrorCode / 重复提交）两份代码都在', () => {
    for (const src of [apiReplaySrc, urlExtractorSrc]) {
      expect(src).toContain('bizErrorCode');
      expect(src).toContain("'3001'");
      expect(src).toContain('重复提交');
      expect(src).toContain('isDuplicateTaskError');
    }
  });
});
