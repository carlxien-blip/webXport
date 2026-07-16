// 从一组 poll 请求中挑出"最像返回下载 URL"的那条作为主循环。
// 抽成纯函数有两个目的：
//   1. api-replay.ts 调用它做实际重放
//   2. 离线 replay 验证器（scripts/replay-validator.ts + agent）
//      可以拿诊断包里的 sanitized polls 喂进来对比"老规则 vs 新规则"行为
//
// 故意不依赖 RuleSet / CompiledRules——poll 选择只关心 path 关键字 +
// method，输入收窄成 PollLike 让验证器不需要复刻整套 chain detect。

export interface PollLike {
  url: string;
  method: string;
}

export interface PollPickerRules {
  /** 优先级 1：path 匹配此正则的 POST 直接胜出（拼多多 task/getUrl 这类
   *  "拿现成下载 URL"端点）。
   *  默认 = 现行规则；传 `/$^/` 模拟"v0.2 之前没有 priority 1"的老行为，
   *  用来跑 A/B：老规则会选错（list），新规则选对（getUrl）。 */
  urlRetrievalPathRegex: RegExp;
  /** 优先级 3：path 含这些关键字的 GET 兜底 */
  preferredPollPaths: RegExp[];
}

export interface PickedPoll {
  url: string;
  index: number;
  /** 哪条优先级让它胜出——便于 agent 报告判定来源 */
  reason: 'url_retrieval_path' | 'first_post' | 'preferred_path_get' | 'last_fallback';
}

export const DEFAULT_URL_RETRIEVAL_PATH_REGEX =
  /\/(get|fetch)(url|fileurl|downloadurl|file[_-]?url|download[_-]?url)\b/i;

export const DEFAULT_PREFERRED_POLL_PATHS = [
  // ⚠️ 与 api-replay.ts in-tab pickPollTemplate 的优先级 3 正则镜像，改一边必须同时改另一边。
  // link\b：淘宝星河 union.adstar.ufc.rpt.filelink.json 这类「换下载链接」端点。
  /url\b|query|getdownload|fetchurl|geturl|link\b/i,
];

export const DEFAULT_POLL_PICKER_RULES: PollPickerRules = {
  urlRetrievalPathRegex: DEFAULT_URL_RETRIEVAL_PATH_REGEX,
  preferredPollPaths: DEFAULT_PREFERRED_POLL_PATHS,
};

/** "v0.2 修复前"的老规则——没有 priority 1，会选到 task/list 这种非下载端点。
 *  专门留给离线验证器用，证明老 diag case 用新规则修对了。 */
export const LEGACY_POLL_PICKER_RULES: PollPickerRules = {
  urlRetrievalPathRegex: /$^/,
  preferredPollPaths: DEFAULT_PREFERRED_POLL_PATHS,
};

export function pickPollTemplate(
  polls: PollLike[],
  rules: PollPickerRules = DEFAULT_POLL_PICKER_RULES,
): PickedPoll | null {
  if (polls.length === 0) return null;

  const pathOf = (u: string): string | null => {
    try { return new URL(u).pathname.toLowerCase(); } catch { return null; }
  };

  // 1. URL-retrieval 端点（POST /task/getUrl 这类）
  for (let i = 0; i < polls.length; i++) {
    const p = pathOf(polls[i].url);
    if (p && rules.urlRetrievalPathRegex.test(p)) {
      return { url: polls[i].url, index: i, reason: 'url_retrieval_path' };
    }
  }

  // 2. 任意 POST poll（list / query 这类"列任务"端点）
  for (let i = 0; i < polls.length; i++) {
    if (polls[i].method === 'POST') {
      return { url: polls[i].url, index: i, reason: 'first_post' };
    }
  }

  // 3. path 含关键字的 GET（小红书千帆这类）
  for (let i = 0; i < polls.length; i++) {
    const p = pathOf(polls[i].url);
    if (p && rules.preferredPollPaths.some(r => r.test(p))) {
      return { url: polls[i].url, index: i, reason: 'preferred_path_get' };
    }
  }

  // 4. 兜底：最后一个
  return {
    url: polls[polls.length - 1].url,
    index: polls.length - 1,
    reason: 'last_fallback',
  };
}
