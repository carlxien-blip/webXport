// 检测规则集中处。v0.2 路线图 #2：把所有"会随新平台扩展"的可调旋钮抽到这里，
// 后续支持从 webxport.cn/rules.json 拉远程版本，新平台不发版即可适配。
//
// 不放在这里的：
//   - 结构化逻辑（lenient poll 同主域判断、submit fallback "earliest poll 前同
//     host 最后一个 POST" 等）—— 这些是行为，不是数据，必须随版本发布
//   - 正则的 lookaround（如 (?<!\d)\d{13}(?!\d)）—— 算法层面已定型，不调

import type { ApiParamType } from './types';

/** Regex stored as a string + flags so it can roundtrip JSON. */
export interface RegexSpec {
  p: string;
  /** Default 'i' (case-insensitive). Pass empty string to opt out. */
  f?: string;
}

export interface RuleSet {
  /** Semver-ish or date-based. Lets us track which rules version produced a chain. */
  version: string;

  // ── 时间窗口 / 范围 ──────────────────────────────────────────
  /** Look-back window when correlating download events with API requests. */
  chainWindowMs: number;
  /** Year sanity for date detection. */
  yearMin: number;
  yearMax: number;
  /** 日期滚动锚定的平台时区(IANA,如 'Asia/Shanghai')。resolveExpression/formatForType
   *  用它把"昨天/近N天"算成【平台】的民用日期,而非用户 OS 本地时区——OS 设在别的时区
   *  (如美国)时,不带这个锚会算错一整天。默认 Asia/Shanghai(当前 CN 平台全是北京时间)。
   *  远程规则可下发覆盖(海外平台如 Shopee 可换);缺省/老版远程规则没这字段 → 回退默认。 */
  platformTimeZone?: string;

  // ── URL 模式（regex） ────────────────────────────────────────
  patterns: {
    /** POST URL 看着像 submit / start task */
    submitUrl: RegexSpec[];
    /** GET URL 看着像 poll / status check */
    pollUrl: RegexSpec[];
    /** URL 看着像"拿现成 task 的下载 URL"（拼多多 task/getUrl、有赞 fetchUrl 这类）。
     *  这种 POST 不是创建任务的真 submit——而是用上一步 task/add 返回的 jobId
     *  问服务器要签名下载 URL。Detector 会从 submit 候选里排除它，并把它当成
     *  POST 类型的 poll（replayer 会原样 POST 但替换 body 里的 task id）。 */
    urlRetrievalUrl: RegexSpec[];
    /** URL 看着像最终下载（响应 CT 不老实时兜底）*/
    finalUrlHints: RegexSpec[];
    /** 响应 Content-Type 看着像二进制下载 */
    binaryContentTypes: RegexSpec[];
    /** 噪声域名（黑名单） */
    noiseDomains: RegexSpec[];
    /** 噪声路径（黑名单） */
    noisePaths: RegexSpec[];
    /** 噪声完整 URL（黑名单） */
    noiseUrls: RegexSpec[];
    /** pickPollTemplate 偏好的 path 关键词 */
    preferredPollPaths: RegexSpec[];
  };

  // ── api-replay 用到的 key 列表 ───────────────────────────────
  /** findTaskId 搜索顺序（按优先级） */
  taskIdKeys: string[];
  /** URL query 中作 task_id 占位的 key 名 */
  taskIdUrlParamKeys: string[];
  /** findDownloadableUrl 在 object 里探的 key 名 */
  downloadableUrlKeys: string[];
  /** 签名 query 参数（不要被 AI 替换）*/
  signatureUrlParams: string[];

  // ── api-params 默认参数类型（保留以防后续配置） ───────────────
  defaultParamType: ApiParamType;
}

export const DEFAULT_RULES: RuleSet = {
  version: '2026-07-16.1',
  chainWindowMs: 600_000,
  yearMin: 2020,
  yearMax: 2030,
  platformTimeZone: 'Asia/Shanghai',

  patterns: {
    submitUrl: [
      { p: '\\/(submit|start|create|export|generate|trigger|commit|enqueue)(?:[A-Z]|[^A-Za-z]|$)', f: '' },
      { p: '\\/(Submit|Start|Create|Export|Generate|Trigger|Commit|Enqueue)(?:[A-Z]|[^A-Za-z]|$)', f: '' },
      { p: '\\/task\\/(submit|start|create|commit|Submit|Start|Create|Commit)?$', f: '' },
      // 京准通(jzt.jd.com)效果报表：生成报表那步叫 downloadData，不含通用 submit 关键词。
      { p: '\\/downloadData(?:\\?|$)', f: '' },
      // 淘宝星河(adstar.alimama.com)：mtop 网关方法名整段点分（/gateway.unionpub/
      // union.adstar.ufc.rpt.taskstart.json），"start" 不在 / 后，通用规则罩不住。
      // 按 union.adstar.ufc 命名空间收窄，不误伤别的平台。
      { p: 'union\\.adstar\\.ufc\\.rpt\\.taskstart\\.json', f: '' },
    ],
    pollUrl: [
      { p: 'task[_-]?id=' },
      { p: '(download|report|export|job|file)[_-]?id=' },
      { p: '\\/task\\/(detail|status|progress|result)' },
      { p: '\\/(status|progress|result)(\\/|$|\\?)' },
      { p: 'get[_-]?download[_-]?url' },
      // 淘宝星河：filelink = 「任务就绪后换签名 OSS URL」端点（OSS 签名 TTL 仅 ~10s，
      // 重放必须 live 现取）。故意**不收 process.list**（纯状态列表、不带 URL）——
      // 已发布扩展的 in-tab poll 模板选择器兜底是「最后一个 poll」，若 process.list
      // 也进 polls 且恰好排最后，重放会轮询一个永远不给 URL 的端点直到超时。
      { p: 'union\\.adstar\\.ufc\\.rpt\\.filelink\\.json' },
    ],
    urlRetrievalUrl: [
      // 末段路径形如 getUrl / getFileUrl / getDownloadUrl / fetchUrl / queryUrl
      { p: '\\/(get|fetch|query)[_-]?(url|fileUrl|downloadUrl|file[_-]?url|download[_-]?url|link)(?:\\?|$)' },
      // /task/list, /task/query, /exports/list, /job/status 这类"查询已有任务"端点。
      // 必须前缀是 task/job/export/report/download/file，避免误伤普通业务 list（订单 list 等）。
      { p: '\\/(task|job|exports?|reports?|downloads?|files?)\\/(list|query|search|poll|status)(?:\\?|$|\\/)' },
      // 京准通(jzt.jd.com)下载中心列表：/asyn/download/reportInfo/list（POST，返回已生成报表列表+下载URL）。
      { p: '\\/reportInfo\\/list(?:\\?|$)' },
    ],
    finalUrlHints: [
      { p: '\\.(xlsx?|csv|pdf|zip|docx?)(\\?|$)' },
      { p: 'download[_-]?file' },
      { p: 'export[_-]?(file|data|report)' },
      { p: 'generate[_-]?report' },
    ],
    binaryContentTypes: [
      { p: 'application\\/octet-stream' },
      { p: 'application\\/vnd\\.openxmlformats' },
      { p: 'application\\/vnd\\.ms-excel' },
      { p: 'application\\/zip' },
      { p: 'application\\/x-zip' },
      { p: 'application\\/pdf' },
      { p: 'text\\/csv' },
    ],
    noiseDomains: [
      { p: '^tracker\\.' },
      { p: '^apm[-.]?fe\\.' },
      { p: '^apm\\.' },
      { p: '^mon\\.' },
      { p: '^mcs\\.' },
      { p: 'tracker$' },
      { p: 'telemetry' },
      { p: 'sentry' },
      { p: '^lf3-config\\.' },
      { p: '-config\\.bytetcc\\.' },
      { p: '^spider-tracker\\.' },
    ],
    noisePaths: [
      { p: '^\\/track(\\/|$)' },
      { p: '^\\/collect(\\/|$)' },
      { p: '^\\/event(\\/|$)' },
      { p: '^\\/pixel(\\/|$)' },
      { p: '^\\/beacon(\\/|$)' },
      { p: '^\\/monitor_browser(\\/|$)' },
    ],
    noiseUrls: [
      { p: 'mcs\\.zijieapi\\.com\\/list' },
      { p: 'mon\\.zijieapi\\.com\\/monitor_browser' },
      { p: 'lf3-config\\.bytetcc\\.com' },
      { p: 'apm-fe\\.xiaohongshu\\.com' },
      { p: 'apm\\.xiaohongshu\\.com' },
      { p: 'spider-tracker\\.xiaohongshu\\.com' },
    ],
    preferredPollPaths: [
      { p: 'url\\b|query|getdownload|fetchurl|geturl' },
    ],
  },

  taskIdKeys: [
    'task_id', 'taskId', 'taskID', 'taskCode',
    'download_id', 'downloadId', 'downloadID',
    'job_id', 'jobId', 'jobID',
    'report_id', 'reportId', 'reportID',
    'export_id', 'exportId', 'exportID',
    'request_id', 'requestId',
    'id',
  ],
  taskIdUrlParamKeys: [
    'task_id', 'taskId', 'taskID',
    'download_id', 'downloadId', 'downloadID',
    'job_id', 'jobId', 'jobID',
    'report_id', 'reportId', 'reportID',
    'export_id', 'exportId', 'exportID',
    'id',
  ],
  downloadableUrlKeys: [
    'url', 'download_url', 'downloadUrl',
    'file_url', 'fileUrl',
    'data_url', 'dataUrl',
    'href',
    'ossUrl', 'oss_url',
    'reportUrl', 'report_url',
  ],
  signatureUrlParams: [
    // AWS S3 v4
    'x-amz-credential', 'x-amz-date', 'x-amz-signature',
    'x-amz-signedheaders', 'x-amz-expires', 'x-amz-algorithm',
    'x-amz-security-token',
    // Aliyun OSS
    'signature', 'expires', 'ossaccesskeyid', 'security-token',
    // Tencent COS
    'q-sign-time', 'q-key-time', 'q-signature', 'q-sign-algorithm',
    'q-ak', 'q-header-list', 'q-url-param-list',
  ],

  defaultParamType: 'date',
};

// ─────────────────────────────────────────────────────────────────────
// 编译缓存：把 RegexSpec 转 RegExp 一次，复用
// ─────────────────────────────────────────────────────────────────────

export interface CompiledRules {
  raw: RuleSet;
  patterns: {
    submitUrl: RegExp[];
    pollUrl: RegExp[];
    urlRetrievalUrl: RegExp[];
    finalUrlHints: RegExp[];
    binaryContentTypes: RegExp[];
    noiseDomains: RegExp[];
    noisePaths: RegExp[];
    noiseUrls: RegExp[];
    preferredPollPaths: RegExp[];
  };
}

function compileRegex(spec: RegexSpec): RegExp {
  return new RegExp(spec.p, spec.f ?? 'i');
}

function compileGroup(specs: RegexSpec[]): RegExp[] {
  return specs.map(compileRegex);
}

let cached: CompiledRules | null = null;
let cachedFor: RuleSet | null = null;
let remoteRules: RuleSet | null = null;

/** Called by rules-loader after fetching from webxport.cn. Pass null to revert
 *  to bundled DEFAULT_RULES (used when remote returns malformed payload). */
export function setRemoteRules(rs: RuleSet | null): void {
  remoteRules = rs;
  invalidateRulesCache();
}

export function getActiveRulesVersion(): string {
  return (remoteRules ?? DEFAULT_RULES).version;
}

/** Get current effective rules. Remote overlay if loaded; otherwise bundled. */
export function getRules(): CompiledRules {
  const rs = remoteRules ?? DEFAULT_RULES;
  if (cached && cachedFor === rs) return cached;
  cached = {
    raw: rs,
    patterns: {
      submitUrl: compileGroup(rs.patterns.submitUrl),
      pollUrl: compileGroup(rs.patterns.pollUrl),
      // 远程规则（webxport.cn/api/rules）发布在引入 urlRetrievalUrl 之前的版本里
      // 没这个字段——必须回退到 bundled DEFAULT，而不是空数组。空数组会让拼多多
      // task/getUrl 这种 url-retrieval POST 当成真 submit，整张链都错。
      urlRetrievalUrl: compileGroup(
        rs.patterns.urlRetrievalUrl ?? DEFAULT_RULES.patterns.urlRetrievalUrl
      ),
      finalUrlHints: compileGroup(rs.patterns.finalUrlHints),
      binaryContentTypes: compileGroup(rs.patterns.binaryContentTypes),
      noiseDomains: compileGroup(rs.patterns.noiseDomains),
      noisePaths: compileGroup(rs.patterns.noisePaths),
      noiseUrls: compileGroup(rs.patterns.noiseUrls),
      preferredPollPaths: compileGroup(rs.patterns.preferredPollPaths),
    },
  };
  cachedFor = rs;
  return cached;
}

export function invalidateRulesCache(): void {
  cached = null;
  cachedFor = null;
}

// ─────────────────────────────────────────────────────────────────────
// 校验：远程载荷必须长得像 RuleSet 才能采纳
// ─────────────────────────────────────────────────────────────────────

function isRegexSpecArray(v: unknown): v is RegexSpec[] {
  return Array.isArray(v) && v.every(x =>
    x && typeof x === 'object' && typeof (x as RegexSpec).p === 'string'
  );
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(x => typeof x === 'string');
}

/** True if `obj` parses as a valid RuleSet. Also confirms every regex compiles
 *  (so a malformed pattern can't slip through and crash detection at runtime). */
export function validateRuleSet(obj: unknown): obj is RuleSet {
  if (!obj || typeof obj !== 'object') return false;
  const o = obj as Record<string, unknown>;
  if (typeof o.version !== 'string') return false;
  if (typeof o.chainWindowMs !== 'number' || o.chainWindowMs < 1000) return false;
  if (typeof o.yearMin !== 'number' || typeof o.yearMax !== 'number') return false;
  // platformTimeZone 可选(老版远程规则没有 → 回退 bundled 默认 Asia/Shanghai);若带了必须是字符串。
  if (o.platformTimeZone !== undefined && typeof o.platformTimeZone !== 'string') return false;
  if (!o.patterns || typeof o.patterns !== 'object') return false;
  const p = o.patterns as Record<string, unknown>;
  const patternGroups = [
    'submitUrl', 'pollUrl', 'finalUrlHints', 'binaryContentTypes',
    'noiseDomains', 'noisePaths', 'noiseUrls', 'preferredPollPaths',
  ];
  for (const g of patternGroups) {
    if (!isRegexSpecArray(p[g])) return false;
    for (const spec of p[g] as RegexSpec[]) {
      try { new RegExp(spec.p, spec.f ?? 'i'); } catch { return false; }
    }
  }
  for (const k of ['taskIdKeys', 'taskIdUrlParamKeys', 'downloadableUrlKeys', 'signatureUrlParams'] as const) {
    if (!isStringArray(o[k])) return false;
  }
  return true;
}
