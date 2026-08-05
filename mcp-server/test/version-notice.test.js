// 旧扩展版本提醒的测试。跑的是编译产物 dist/ —— mcp-server 没有测试框架，
// 用 node 内置 test runner，零新依赖，顺带也验了 build output 是好的。
//   运行：npm test   （= npm run build && node --test test/）
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  compareVersions,
  isParseableVersion,
  classifyStaleness,
  renderNotice,
  fetchLatestInfo,
  maybeBuildNotice,
  resetNoticeStateForTest,
} from '../dist/version-notice.js';

const LATEST = '0.3.50';
const DOWNLOAD = 'https://webxport.cn/webxport-0.3.50.zip';

/** 把 extension-version.json 的抓取换成假的，测试永不碰网络。 */
function stubFetch({ ok = true, body = { latest: LATEST, downloadUrl: DOWNLOAD }, throws = false } = {}) {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (throws) throw new Error('ENOTFOUND webxport.cn');
    return { ok, status: ok ? 200 : 503, json: async () => body };
  };
  return () => calls;
}

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
  resetNoticeStateForTest();
});

// ---- 纯函数 ----

test('compareVersions 按数字段比较，不是字典序', () => {
  assert.ok(compareVersions('0.3.50', '0.3.9') > 0, '0.3.50 应该大于 0.3.9');
  assert.ok(compareVersions('0.3.23', '0.3.50') < 0);
  assert.equal(compareVersions('0.3.44', '0.3.44'), 0);
  assert.ok(compareVersions('1.0.0', '0.9.99') > 0);
});

test('isParseableVersion 只认三段数字，认出 "?" 这种未知值', () => {
  assert.equal(isParseableVersion('0.3.23'), true);
  assert.equal(isParseableVersion('?'), false);
  assert.equal(isParseableVersion(''), false);
  assert.equal(isParseableVersion(undefined), false);
  assert.equal(isParseableVersion('0.3'), false);
});

test('classifyStaleness 分级：0.3.44 及更早=severe，之后=mild，最新=current', () => {
  // 生产诊断里那四个报错大户全部落在 severe
  for (const v of ['0.3.23', '0.3.39', '0.3.40', '0.3.44']) {
    assert.equal(classifyStaleness(v, LATEST), 'severe', `${v} 应该是 severe`);
  }
  assert.equal(classifyStaleness('0.3.45', LATEST), 'mild');
  assert.equal(classifyStaleness('0.3.49', LATEST), 'mild');
  assert.equal(classifyStaleness('0.3.50', LATEST), 'current');
  assert.equal(classifyStaleness('0.3.51', LATEST), 'current', '比线上还新（本地开发版）不该提醒');
  assert.equal(classifyStaleness(null, LATEST), 'unknown');
});

test('renderNotice(severe) 带当前版本、最新版本、下载地址和三步更新步骤', () => {
  const text = renderNotice('severe', '0.3.23', { latest: LATEST, downloadUrl: DOWNLOAD });
  assert.match(text, /0\.3\.23/);
  assert.match(text, /0\.3\.50/);
  assert.match(text, /webxport-0\.3\.50\.zip/);
  assert.match(text, /静默丢数据/, 'severe 语气要重、点名静默丢数据');
  assert.match(text, /chrome:\/\/extensions/);
  assert.match(text, /加载已解压的扩展程序/);
  assert.match(text, /告诉用户/, '要明确要求 agent 转达给用户');
});

test('renderNotice(mild) 语气轻，不喊静默丢数据，但仍给得出更新方法', () => {
  const text = renderNotice('mild', '0.3.49', { latest: LATEST, downloadUrl: DOWNLOAD });
  assert.match(text, /0\.3\.49/);
  assert.match(text, /不影响当前使用/);
  assert.doesNotMatch(text, /静默丢数据/);
  assert.match(text, /chrome:\/\/extensions/);
});

test('renderNotice 在没有 downloadUrl 时退回站点首页，不出现 null', () => {
  const text = renderNotice('severe', '0.3.23', { latest: LATEST, downloadUrl: null });
  assert.doesNotMatch(text, /null/);
  assert.match(text, /https:\/\/webxport\.cn/);
});

// ---- 拉取最新版号 ----

test('fetchLatestInfo 解析 extension-version.json 并缓存，不重复打网络', async () => {
  const calls = stubFetch();
  const a = await fetchLatestInfo();
  const b = await fetchLatestInfo();
  assert.deepEqual(a, { latest: LATEST, downloadUrl: DOWNLOAD });
  assert.deepEqual(b, a);
  assert.equal(calls(), 1, '第二次应该命中缓存');
});

test('fetchLatestInfo 网络抛错时返回 null 而不是炸掉', async () => {
  stubFetch({ throws: true });
  assert.equal(await fetchLatestInfo(), null);
});

test('fetchLatestInfo 遇到 HTTP 错误或畸形 JSON 都返回 null', async () => {
  stubFetch({ ok: false });
  assert.equal(await fetchLatestInfo(), null);

  resetNoticeStateForTest();
  stubFetch({ body: { latest: 'not-a-version' } });
  assert.equal(await fetchLatestInfo(), null);
});

// ---- 触发策略 ----

test('旧版扩展 → 第一次调用就给出 severe 提醒', async () => {
  stubFetch();
  const notice = await maybeBuildNotice({ versions: ['0.3.23'], failed: false });
  assert.ok(notice, '旧版必须提醒');
  assert.match(notice, /0\.3\.23/);
  assert.match(notice, /0\.3\.50/);
  assert.match(notice, /静默丢数据/);
});

test('最新版扩展 → 一次都不提醒（成功和失败都不提）', async () => {
  stubFetch();
  assert.equal(await maybeBuildNotice({ versions: [LATEST], failed: false }), null);
  assert.equal(await maybeBuildNotice({ versions: [LATEST], failed: true }), null);
});

test('每个 session 只主动提醒一次——调用成功时不反复刷', async () => {
  stubFetch();
  assert.ok(await maybeBuildNotice({ versions: ['0.3.23'], failed: false }));
  assert.equal(await maybeBuildNotice({ versions: ['0.3.23'], failed: false }), null);
  assert.equal(await maybeBuildNotice({ versions: ['0.3.23'], failed: false }), null);
});

test('severe + 调用失败 → 再提醒，但有上限（共 3 次）不刷屏', async () => {
  stubFetch();
  const got = [];
  for (let i = 0; i < 6; i++) {
    const n = await maybeBuildNotice({ versions: ['0.3.23'], failed: true });
    if (n) got.push(n);
  }
  assert.equal(got.length, 3, 'severe 失败路径总共只该出现 3 次');
});

test('mild 落后只提一次，失败也不追加', async () => {
  stubFetch();
  assert.ok(await maybeBuildNotice({ versions: ['0.3.49'], failed: false }));
  assert.equal(await maybeBuildNotice({ versions: ['0.3.49'], failed: true }), null);
  assert.equal(await maybeBuildNotice({ versions: ['0.3.49'], failed: true }), null);
});

test('多个 Chrome 连着时按最旧的那个判定', async () => {
  stubFetch();
  const notice = await maybeBuildNotice({ versions: [LATEST, '0.3.40', '0.3.49'], failed: false });
  assert.ok(notice);
  assert.match(notice, /0\.3\.40/, '应该点名最旧的 0.3.40');
  assert.match(notice, /静默丢数据/);
});

// ---- 优雅降级 ----

test('拿不到版本号（扩展报 "?"）→ 不报错，给一条通用提醒', async () => {
  stubFetch();
  const notice = await maybeBuildNotice({ versions: ['?'], failed: false });
  assert.ok(notice, '未知版本也该退而求其次提一句');
  assert.match(notice, /无法确认/);
  assert.match(notice, /0\.3\.50/);
  assert.doesNotMatch(notice, /undefined|null/);
});

test('拉不到 extension-version.json → 静默不提醒，绝不抛错', async () => {
  stubFetch({ throws: true });
  assert.equal(await maybeBuildNotice({ versions: ['0.3.23'], failed: true }), null);
});

test('没有扩展连接时不提醒（那是连接问题，不是版本问题）', async () => {
  const calls = stubFetch();
  assert.equal(await maybeBuildNotice({ versions: [], failed: true }), null);
  assert.equal(calls(), 0, '连接都没有就不该去打网络');
});
