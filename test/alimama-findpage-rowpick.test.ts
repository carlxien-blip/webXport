// (B) 阿里妈妈万相台 findPage LIST 形态按【报表日期】选行的兜底(2026-07-23)。
//
// 背景(STATUS 2026-07-22 诊断 (B)):万相台异步导出有两种录制形态——
//   ① submit → 按新 taskId poll getDownloadUrl → OSS(Carl 实测的这条,走 taskId 精确匹配)
//   ② submit → 下载列表 findPage(多行历史任务)→ 挑一行下
// 形态②里 taskId 认不出时,旧逻辑(findDownloadableUrl 抓列表第一条)会拿到【旧任务】文件。
// pickListRowUrlByDate 按 name/file/title 里的报表日期挑那条【新行】;挑不到 → null,继续轮询。
//
// 本测试锁:① 按日期挑对新行 ② 抓不到该日期返 null(绝不退回抓旧行) ③ 旧的"抓第一条"
// 确实会拿旧行(反例,证明兜底有必要) ④ taskId 路径(findUrlForTask)完全不受影响。

import { describe, it, expect } from 'vitest';
import {
  pickListRowUrlByDate,
  isListyResponse,
  extractDownloadableUrl,
  findUrlForTask,
} from '../src/background/url-extractor';
import { DEFAULT_RULES } from '../src/shared/rules';

const opts = { submitOrigin: 'https://one.alimama.com', keys: DEFAULT_RULES.downloadableUrlKeys };

const OLD_URL = 'https://dl.oss-cn-hangzhou.aliyuncs.com/old_20260710.zip?Signature=aaa&Expires=1';
const NEW_URL = 'https://dl.oss-cn-hangzhou.aliyuncs.com/new_20260720.zip?Signature=bbb&Expires=2';

// 万相台 findPage 下载列表:两行历史任务(旧日期在前 + 新日期在后),各带 OSS 下载 URL。
const findPage = {
  code: 0,
  data: {
    list: [
      { taskId: 21219000, taskName: '营销场景报表_2026-07-10_2026-07-10', gmtCreate: 1000, ossUrl: OLD_URL },
      { taskId: 21219896, taskName: '营销场景报表_2026-07-20_2026-07-20', gmtCreate: 2000, ossUrl: NEW_URL },
    ],
  },
};

describe('万相台 findPage LIST 按报表日期选行', () => {
  it('响应被识别为列表型', () => {
    expect(isListyResponse(findPage)).toBe(true);
  });

  it('按请求的报表日期挑到【新行】的下载 URL,不是列表第一条(旧行)', () => {
    expect(pickListRowUrlByDate(findPage, '2026-07-20', opts)).toBe(NEW_URL);
  });

  it('请求旧日期时也精确挑到旧行(按日期,不是按顺序)', () => {
    expect(pickListRowUrlByDate(findPage, '2026-07-10', opts)).toBe(OLD_URL);
  });

  it('列表里没有该日期的任务 → null(继续轮询,绝不退回抓旧行)', () => {
    expect(pickListRowUrlByDate(findPage, '2026-07-19', opts)).toBeNull();
  });

  it('反例:旧的"抓第一条"(findDownloadableUrl)会拿到旧行 → 证明兜底有必要', () => {
    // 列表第一条是 07-10 旧任务;不按日期挑就会下错文件。
    expect(extractDownloadableUrl(findPage, opts)).toBe(OLD_URL);
  });

  it('taskId 路径不受影响:findUrlForTask 仍按 taskId 精确匹配新行', () => {
    // Carl 实测的 per-taskId 链走这条,兜底不触碰它。
    expect(findUrlForTask(findPage, '21219896', opts)).toEqual({ found: true, url: NEW_URL });
  });
});
