import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  pickPollTemplate,
  DEFAULT_POLL_PICKER_RULES,
  LEGACY_POLL_PICKER_RULES,
} from '../src/shared/poll-picker';

describe('pickPollTemplate — 单元行为', () => {
  it('两个 poll，含 getUrl 路径，DEFAULT 规则选 getUrl', () => {
    const polls = [
      { url: 'https://mms.pinduoduo.com/mars/shop/orders/export/task/list', method: 'POST' },
      { url: 'https://mms.pinduoduo.com/mars/shop/orders/export/task/getUrl', method: 'POST' },
    ];
    const r = pickPollTemplate(polls, DEFAULT_POLL_PICKER_RULES);
    expect(r?.index).toBe(1);
    expect(r?.reason).toBe('url_retrieval_path');
  });

  it('同样的两个 poll，LEGACY 规则选 list（v0.2 之前的破行为）', () => {
    const polls = [
      { url: 'https://mms.pinduoduo.com/mars/shop/orders/export/task/list', method: 'POST' },
      { url: 'https://mms.pinduoduo.com/mars/shop/orders/export/task/getUrl', method: 'POST' },
    ];
    const r = pickPollTemplate(polls, LEGACY_POLL_PICKER_RULES);
    expect(r?.index).toBe(0);
    expect(r?.reason).toBe('first_post');
  });

  it('只有 GET 兜底情况——走 preferredPollPaths', () => {
    const polls = [
      { url: 'https://ark.xiaohongshu.com/api/edith/long_task/task/detail?task_id=x', method: 'GET' },
    ];
    const r = pickPollTemplate(polls, DEFAULT_POLL_PICKER_RULES);
    expect(r?.reason).toBe('last_fallback');
  });

  it('淘宝星河 filelink（link\\b）走 preferredPollPaths，优先于最后兜底', () => {
    // 即便 filelink 不排最后（页面双定时器轮询，顺序随机），也要选中它当主循环
    const polls = [
      { url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.filelink.json?t=1', method: 'GET' },
      { url: 'https://adstar.alimama.com/openapi/param2/1/gateway.unionpub/union.adstar.ufc.rpt.process.list.json?t=2', method: 'GET' },
    ];
    const r = pickPollTemplate(polls, DEFAULT_POLL_PICKER_RULES);
    expect(r?.url).toContain('rpt.filelink.json');
    expect(r?.reason).toBe('preferred_path_get');
  });

  it('polls 为空 → null', () => {
    expect(pickPollTemplate([], DEFAULT_POLL_PICKER_RULES)).toBeNull();
  });

  it('fetchUrl / fetchurl / getFileUrl / getDownloadUrl 都算 url-retrieval', () => {
    for (const p of ['/api/fetchUrl', '/api/fetchurl', '/api/getFileUrl', '/api/getDownloadUrl']) {
      const polls = [{ url: `https://x.com${p}`, method: 'POST' }];
      const r = pickPollTemplate(polls, DEFAULT_POLL_PICKER_RULES);
      expect(r?.reason, p).toBe('url_retrieval_path');
    }
  });
});

describe('pickPollTemplate — 离线 replay 验证（基于真实诊断包）', () => {
  it('PDD poll-exhausted 诊断包：新规则改变了 poll 选择', () => {
    const diagPath = join(__dirname, 'fixtures', 'pdd-poll-exhausted.json');
    const diag = JSON.parse(readFileSync(diagPath, 'utf-8'));

    expect(diag.chains).toHaveLength(1);
    const polls = diag.chains[0].polls.map((p: { host: string; path: string; method: string }) => ({
      url: `https://${p.host}${p.path}`,
      method: p.method,
    }));

    const legacy = pickPollTemplate(polls, LEGACY_POLL_PICKER_RULES);
    const current = pickPollTemplate(polls, DEFAULT_POLL_PICKER_RULES);

    // 老规则错选 list
    expect(legacy?.url).toContain('/task/list');
    // 新规则对选 getUrl
    expect(current?.url).toContain('/task/getUrl');
    // 行为差异——证明这条诊断包属于"已被新规则修复"的 case
    expect(legacy?.url).not.toBe(current?.url);
  });
});
