// v0.2 Phase 2 — parameter detection, default resolution, body+URL injection.
//
// 录制完成时:  detectParams(chains)       → ApiParam[]
// 运行时:     resolveValues(params, ai)  → 真正日期字符串
//             applyValuesToChains(chains, params, values) → chain 副本（body + URL 都已注入）
//
// 检测两种来源：
//   - JSON body 里整字段为日期字符串（小红书千帆: startDate/endDate）
//   - URL query value 内的日期子串（抖店罗盘: file_name=...-20260501-20260503.xlsx）

import type { ApiChain, ApiParam, ApiParamType, UrlPatch } from '../shared/types';

interface Hit {
  chainIndex: number;
  /** Canonical name: 'begin_date' | 'end_date' | 'date' | 'date_N' | <field-snake-case> */
  role: string;
  type: ApiParamType;
  sample: string;
  /** Set if this hit came from JSON body */
  bodyPath?: string;
  /** Set if this hit came from URL query */
  urlPatch?: UrlPatch;
}

// ─────────────────────────────────────────────────────────────────────
// 入口
// ─────────────────────────────────────────────────────────────────────

export function detectParams(chains: ApiChain[]): ApiParam[] {
  const hits = [...collectBodyHits(chains), ...collectUrlHits(chains)];
  return groupIntoParams(hits);
}

// ─────────────────────────────────────────────────────────────────────
// JSON body 检测（小红书 等用 POST body 传日期的平台）
// ─────────────────────────────────────────────────────────────────────

function collectBodyHits(chains: ApiChain[]): Hit[] {
  const hits: Hit[] = [];
  for (let i = 0; i < chains.length; i++) {
    const c = chains[i];
    if (!c.submit?.bodyText) continue;
    let body: unknown;
    try {
      body = JSON.parse(c.submit.bodyText);
    } catch {
      // 非 JSON → 尝试按 application/x-www-form-urlencoded 解析（淘宝星河 adstar
      // taskstart：`_tb_token_=...&endTime=2026-07-08+23%3A59%3A59&ext=%7B...%7D`）。
      // 以前这里直接 continue = form 体日期全瞎 → 0 参数 → 重放原样重发录制日期
      // → adstar 服务端判重 bizErrorCode 3001（2026-07-16 栽点）。
      collectFormBodyHits(c.submit.bodyText, i, hits);
      continue;
    }
    walkBodyForDates(body, '', i, hits);
  }
  return hits;
}

// ─────────────────────────────────────────────────────────────────────
// form-urlencoded body 检测 + 注入（淘宝星河 adstar 等）
//
// Hit.bodyPath 用 'form:<decodedKey>' 标记（区别于 JSON pointer）。注入不走
// 「解析→改→重编码」——那会破坏原编码形态（+ vs %20、ext JSON 串）。改走
// 字符串级替换：日期 token 只含 [0-9-]，urlencoded 前后字节不变，直接在目标
// key 的 raw value 里替换,其余参数（_tb_token_ / ext / bizType）原样保留。
// ─────────────────────────────────────────────────────────────────────

const FORM_PATH_PREFIX = 'form:';

function looksLikeFormBody(raw: string): boolean {
  const t = raw.trim();
  if (!t || t.startsWith('{') || t.startsWith('[') || t.startsWith('<')) return false;
  return /^[^=&\s]+=/.test(t);
}

/** form 值解码：+ 先转空格再 decodeURIComponent。坏编码返回 null（跳过该对）。 */
function formDecode(s: string): string | null {
  try {
    return decodeURIComponent(s.replace(/\+/g, '%20'));
  } catch {
    return null;
  }
}

interface FormPair { rawKey: string; rawVal: string; hasEq: boolean }

/** 拆 raw form 体成 [rawKey, rawVal] 对——**不解码**，供注入端做原样替换后重拼。 */
function splitFormPairs(raw: string): FormPair[] {
  return raw.split('&').map(seg => {
    const eq = seg.indexOf('=');
    return eq < 0
      ? { rawKey: seg, rawVal: '', hasEq: false }
      : { rawKey: seg.slice(0, eq), rawVal: seg.slice(eq + 1), hasEq: true };
  });
}

function joinFormPairs(pairs: FormPair[]): string {
  return pairs.map(p => (p.hasEq ? p.rawKey + '=' + p.rawVal : p.rawKey)).join('&');
}

function collectFormBodyHits(raw: string, chainIndex: number, hits: Hit[]): void {
  if (!looksLikeFormBody(raw)) return;
  for (const { rawKey, rawVal } of splitFormPairs(raw)) {
    const key = formDecode(rawKey);
    const val = formDecode(rawVal);
    if (!key || !val) continue;
    if (isSignatureParam(key)) continue;
    // 整值日期字符串（含 YYYY-MM-DD HH:MM:SS）；数字 unix 秒/毫秒沿用 JSON 路的
    // 字段名门控，防 userId / cursor 撞 10 位数字。
    let type = matchWholeDateString(val);
    if (!type && /^(\d{10}|\d{13})$/.test(val) && looksLikeDateField(key)) {
      type = matchWholeDateNumber(Number(val));
    }
    if (!type) continue;
    hits.push({
      chainIndex,
      role: canonicalRoleFromFieldName(key),
      type,
      sample: val,
      bodyPath: FORM_PATH_PREFIX + key,
    });
  }
}

/** 在单个 raw form value 里做编码形态不变的日期替换。
 *  date_with_time 只换前 10 位日期（formatForType 已保留时间后缀，且时间部分
 *  在 raw 里是 %3A/+ 编码——不碰它就不会破坏形态）。找不到 token 返回 null。 */
function substituteInRawFormValue(
  rawVal: string,
  oldFormatted: string,
  newFormatted: string,
  type: ApiParamType
): string | null {
  let oldTok = oldFormatted;
  let newTok = newFormatted;
  if (type === 'date_with_time') {
    oldTok = oldFormatted.slice(0, 10);
    newTok = newFormatted.slice(0, 10);
  }
  if (rawVal.includes(oldTok)) return rawVal.replace(oldTok, newTok);
  // date_slash 等 token 含被编码字符（/ → %2F）的兜底
  const encOld = encodeURIComponent(oldTok);
  if (rawVal.includes(encOld)) return rawVal.replace(encOld, encodeURIComponent(newTok));
  return null;
}

/** form 体注入：只改目标 key 的 raw value，其余字节原样。 */
function applyFormBodyPatches(
  bodyText: string,
  ps: ApiParam[],
  values: Record<string, string>
): string {
  const pairs = splitFormPairs(bodyText);
  for (const p of ps) {
    if (values[p.name] === undefined) continue;
    const formKeys = p.paths
      .filter(x => x.startsWith(FORM_PATH_PREFIX))
      .map(x => x.slice(FORM_PATH_PREFIX.length));
    if (formKeys.length === 0) continue;
    const date = reparseDisplayDate(values[p.name]);
    const formatted = formatForType(date, p.type, p.sample);
    for (const pair of pairs) {
      if (!pair.hasEq) continue;
      if (!formKeys.includes(formDecode(pair.rawKey) ?? '')) continue;
      const next = substituteInRawFormValue(pair.rawVal, p.sample, formatted, p.type);
      if (next !== null) pair.rawVal = next;
    }
  }
  return joinFormPairs(pairs);
}

function walkBodyForDates(obj: unknown, path: string, chainIndex: number, hits: Hit[]): void {
  if (obj === null || obj === undefined) return;
  if (typeof obj === 'string') {
    const type = matchWholeDateString(obj);
    if (type) {
      const fieldName = decodePointerSegment(path.split('/').pop() ?? '');
      hits.push({
        chainIndex,
        role: canonicalRoleFromFieldName(fieldName),
        type,
        sample: obj,
        bodyPath: path,
      });
    }
    return;
  }
  // 数字 unix 秒/毫秒——拼多多 task/add body: `{"groupStartTime":1778649507, ...}`
  // 不进这条路径就漏：PDD/Shopee 都用 number 而非 string。
  // 字段名门控：纯数字 10 位很容易撞 userId / shopId / cursor 之类的纯 ID
  // （pagination cursor、订单 ID 全在 unix 秒范围里），必须靠字段名含
  // time/date/day/start/end/begin/from/until 这类语义关键词才接受。
  if (typeof obj === 'number' && Number.isInteger(obj)) {
    const fieldName = decodePointerSegment(path.split('/').pop() ?? '');
    if (!looksLikeDateField(fieldName)) return;
    const type = matchWholeDateNumber(obj);
    if (type) {
      hits.push({
        chainIndex,
        role: canonicalRoleFromFieldName(fieldName),
        type,
        sample: String(obj),
        bodyPath: path,
      });
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      walkBodyForDates(obj[i], `${path}/${i}`, chainIndex, hits);
    }
    return;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      walkBodyForDates(v, `${path}/${encodePointerSegment(k)}`, chainIndex, hits);
    }
  }
}

/** 字段名是否暗示这是个时间字段。挡掉 userId / shopId / cursor 这种 10 位
 *  数字 ID 撞 unix 秒范围的误判。仅用于"我已经看到一个数字，要不要把它当日期"
 *  这一关——string 形式的 YYYY-MM-DD 等不走这一关，它们格式本身就有判别力。 */
function looksLikeDateField(fieldName: string): boolean {
  if (!fieldName) return false;
  const norm = fieldName.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  // 包括复合词：starttime / endTime / createdAt / updatedAt / expireDate ...
  return /\b(date|time|day|start|end|begin|from|until|after|before|since|expire|created|updated|modified|at)\b/.test(norm)
    || /(date|time|day|start|end|begin|from|until|after|before|since|expire|created|updated|modified)/.test(norm);
}

/** 数字 unix 秒 / 毫秒识别。year sanity 2000-2100 与 substring 路径一致。 */
function matchWholeDateNumber(n: number): ApiParamType | null {
  // ms: 13 位
  if (n >= 946684800000 && n <= 4102444800000) return 'date_unix_ms';
  // s: 10 位
  if (n >= 946684800 && n <= 4102444800) return 'date_unix_s';
  return null;
}

function matchWholeDateString(s: string): ApiParamType | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return yearOk(s.slice(0, 4)) ? 'date' : null;
  if (/^\d{4}\/\d{2}\/\d{2}$/.test(s)) return yearOk(s.slice(0, 4)) ? 'date_slash' : null;
  if (/^\d{8}$/.test(s)) return yearOk(s.slice(0, 4)) ? 'date_yyyymmdd' : null;
  // YYYY-MM-DD HH:MM:SS or YYYY-MM-DDTHH:MM:SS — common for "datetime range with
  // second precision" (巨量千川 statQuery uses this). Time portion is preserved
  // on substitution so begin stays at 00:00:00 / end stays at 23:59:59.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(s)) return yearOk(s.slice(0, 4)) ? 'date_with_time' : null;
  return null;
}

// ─────────────────────────────────────────────────────────────────────
// URL query 检测（抖店 等把日期编进 filename 的平台）
// ─────────────────────────────────────────────────────────────────────

import { getRules } from '../shared/rules';

/** Query param names whose values look date-like but are part of cloud-storage
 *  signed URLs (AWS S3 v4, Aliyun OSS, Tencent COS). AI must not substitute
 *  these — changing them breaks the signature.
 *
 *  Computed from getRules() so the list can be remotely extended. */
function isSignatureParam(name: string): boolean {
  const list = getRules().raw.signatureUrlParams;
  const lower = name.toLowerCase();
  return list.some(k => k.toLowerCase() === lower);
}

function collectUrlHits(chains: ApiChain[]): Hit[] {
  const hits: Hit[] = [];
  for (let i = 0; i < chains.length; i++) {
    const chain = chains[i];
    for (const target of ['submit', 'final'] as const) {
      const req = chain[target];
      if (!req) continue;
      // Multi-step: final URL gets replaced by what we extract from poll
      // response at runtime, so date params we'd detect here would never
      // actually get substituted — they'd just clutter the UI as phantom params.
      if (target === 'final' && chain.submit) continue;
      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        continue;
      }
      for (const [k, v] of url.searchParams) {
        if (isSignatureParam(k)) continue;
        const matches = findDateSubstrings(v);
        if (matches.length === 0) continue;

        // Role semantics:
        //   2 dates in ONE value → begin/end pair (抖店 filename "...20260501-20260503...")
        //   1 date in value → use the query-param-name to pick role
        //                     (post_begin_time → begin_date, post_end_time → end_date,
        //                      generic 'date' → date)
        //   3+ → date_1, date_2, ... (rare)
        const roles =
          matches.length === 2 ? ['begin_date', 'end_date']
            : matches.length === 1 ? [canonicalRoleFromFieldName(k)]
              : matches.map((_, idx) => `date_${idx + 1}`);

        for (let j = 0; j < matches.length; j++) {
          const m = matches[j];
          hits.push({
            chainIndex: i,
            role: roles[j],
            type: m.type,
            sample: m.value,
            urlPatch: { target, queryParam: k, start: m.start, end: m.end, type: m.type },
          });
        }
      }
    }
  }
  return hits;
}

interface SubMatch {
  start: number;
  end: number;
  value: string;
  type: ApiParamType;
}

function findDateSubstrings(s: string): SubMatch[] {
  const out: SubMatch[] = [];

  // YYYY-MM-DD and YYYY/MM/DD first (10 chars) so the YYYYMMDD pass below doesn't
  // accidentally match inside them (e.g. "2026-05-01" contains no `\d{8}` run since
  // hyphens break it, so order is just defensive).
  for (const m of s.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    if (!yearOk(m[1])) continue;
    out.push({ start: m.index!, end: m.index! + 10, value: m[0], type: 'date' });
  }
  for (const m of s.matchAll(/(\d{4})\/(\d{2})\/(\d{2})/g)) {
    if (!yearOk(m[1])) continue;
    out.push({ start: m.index!, end: m.index! + 10, value: m[0], type: 'date_slash' });
  }
  // 13-digit Unix ms timestamps, year 2000-2100 range
  // (?<!\d) and (?!\d) prevent matching the leading 13 digits of a longer
  // numeric run — e.g. 巨量千川's 16-digit aavid 1816116436012548 used to
  // shadow as a "valid 2027 timestamp"; this lookaround rejects it.
  for (const m of s.matchAll(/(?<!\d)\d{13}(?!\d)/g)) {
    const ts = parseInt(m[0], 10);
    if (ts < 946684800000 || ts > 4102444800000) continue;
    if (out.some(o => m.index! >= o.start && m.index! < o.end)) continue;
    out.push({ start: m.index!, end: m.index! + 13, value: m[0], type: 'date_unix_ms' });
  }
  // 10-digit Unix seconds, year 2000-2100. Used by Shopee (from=1779292800),
  // Aliexpress, some TikTok ads endpoints. Same lookaround discipline as ms.
  for (const m of s.matchAll(/(?<!\d)\d{10}(?!\d)/g)) {
    const ts = parseInt(m[0], 10);
    if (ts < 946684800 || ts > 4102444800) continue;
    if (out.some(o => m.index! >= o.start && m.index! < o.end)) continue;
    out.push({ start: m.index!, end: m.index! + 10, value: m[0], type: 'date_unix_s' });
  }
  // 8-digit YYYYMMDD with year sanity check (same lookaround protection)
  for (const m of s.matchAll(/(?<!\d)\d{8}(?!\d)/g)) {
    if (!yearOk(m[0].slice(0, 4))) continue;
    // Skip if this 8-digit run is inside a 10/13-digit match we already added
    if (out.some(o => m.index! >= o.start && m.index! < o.end)) continue;
    out.push({ start: m.index!, end: m.index! + 8, value: m[0], type: 'date_yyyymmdd' });
  }
  return out.sort((a, b) => a.start - b.start);
}

// ─────────────────────────────────────────────────────────────────────
// 分组：所有 hits → ApiParam[]
// ─────────────────────────────────────────────────────────────────────

function groupIntoParams(hits: Hit[]): ApiParam[] {
  if (hits.length === 0) return [];
  const tz = platformTz();
  const today = civilDateInTz(new Date(), tz); // 平台时区的今天,不看 OS 本地

  const buckets = new Map<string, Hit[]>();
  for (const h of hits) {
    const key = `${h.chainIndex}::${h.role}`;
    const arr = buckets.get(key) ?? [];
    arr.push(h);
    buckets.set(key, arr);
  }

  const params: ApiParam[] = [];
  for (const [key, bucket] of buckets) {
    const [chainStr, role] = key.split('::');
    const chainIndex = parseInt(chainStr, 10);
    const type = bucket[0].type;
    const sample = mostCommon(bucket.map(h => h.sample));
    const paths = bucket.map(h => h.bodyPath).filter((p): p is string => !!p);
    const urlPatches = bucket.map(h => h.urlPatch).filter((p): p is UrlPatch => !!p);
    params.push({
      name: role,
      type,
      chainIndex,
      paths,
      urlPatches: urlPatches.length > 0 ? urlPatches : undefined,
      default: relativeDefaultFrom(sample, type, today, tz),
      sample,
    });
  }

  params.sort((a, b) => orderKey(a.name).localeCompare(orderKey(b.name)));
  return params;
}

function canonicalRoleFromFieldName(fieldName: string): string {
  // Tokenize: split camelCase, snake_case, kebab-case → lowercase tokens.
  // Need this to catch `post_begin_time` / `postBeginTime` etc. where the begin
  // keyword isn't at the very start or end of the name.
  const norm = fieldName.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  const tokens = norm.split(/[_\-\s]+/);

  const BEGIN = ['start', 'begin', 'from', 'after', 'since'];
  const END = ['end', 'until', 'before', 'thru'];

  // Match a token if it equals OR starts/ends with a keyword — catches un-separated
  // forms like `enddate` / `begintime` that snake/camel split wouldn't break.
  const matchesAny = (token: string, keywords: string[]) =>
    keywords.some(k => token === k || token.startsWith(k) || token.endsWith(k));

  // 'to' is risky (matches `to_address`) — only count it if also a date/time token exists
  const hasDateToken = tokens.some(t => t === 'date' || t === 'time' || t === 'day');

  if (tokens.some(t => matchesAny(t, BEGIN))) return 'begin_date';
  if (tokens.some(t => matchesAny(t, END))) return 'end_date';
  if (hasDateToken && tokens.includes('to')) return 'end_date';
  if (tokens.includes('date') || tokens.includes('day')) return 'date';
  return norm;
}

function orderKey(name: string): string {
  if (name === 'begin_date') return '0_begin_date';
  if (name === 'end_date') return '1_end_date';
  if (name === 'date') return '2_date';
  return '3_' + name;
}

function yearOk(yearStr: string): boolean {
  const y = parseInt(yearStr, 10);
  return y >= 2000 && y <= 2100;
}

function mostCommon<T>(items: T[]): T {
  const count = new Map<T, number>();
  for (const x of items) count.set(x, (count.get(x) ?? 0) + 1);
  let best = items[0], bestN = 0;
  for (const [x, n] of count) {
    if (n > bestN) { best = x; bestN = n; }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────
// 平台时区锚定(2026-07-23):日期滚动必须锚到【平台所在时区】(默认 Asia/Shanghai),
// 绝不能看用户 OS 本地时区——否则 OS 设在美国的用户算出的"昨天"会比北京的昨天差
// 一整天(跨日窗口),抓到错误日期。见 STATUS 2026-07-22 诊断 (C)。
// 所有"今天/昨天/Nd_ago"解析 + 日期格式化都过这里;用 Intl 显式 timeZone,与运行机器 OS 无关。
// 对本就在北京时区的用户 = no-op(civilDateInTz 与旧 startOfDay 输出一致)。
// ─────────────────────────────────────────────────────────────────────

interface CivilParts { y: number; m: number; d: number } // m: 1-12

function platformTz(): string {
  try { return getRules().raw.platformTimeZone || 'Asia/Shanghai'; } catch { return 'Asia/Shanghai'; }
}

/** 某瞬间在 tz 下的民用年月日。Intl 显式 timeZone → 与 OS 时区无关。 */
function civilPartsInTz(instant: Date, tz: string): CivilParts {
  // en-CA → "YYYY-MM-DD"
  const s = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(instant);
  return { y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) };
}

/** 平台民用日期 → 以【本地午夜】Date 返回(local getter 读回即平台年月日)。
 *  这样下游 formatForType 的 date 串格式化(用 getFullYear/getMonth/getDate)天然拿到平台日期,
 *  无需改任何字符串格式化分支;对北京 OS 用户与旧 startOfDay 逐字节一致。 */
function civilDateInTz(instant: Date, tz: string): Date {
  const c = civilPartsInTz(instant, tz);
  return new Date(c.y, c.m - 1, c.d);
}

/** tz 下某瞬间相对 UTC 的偏移(ms)。Asia/Shanghai → +8h;DST 平台取该瞬间实际偏移。 */
function tzOffsetMs(utcMs: number, tz: string): number {
  const p: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs))) p[part.type] = part.value;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUTC - utcMs;
}

/** 民用日期 c 在 tz 下 00:00:00 的 epoch ms(unix 型日期用)。 */
function zonedMidnightMs(c: CivilParts, tz: string): number {
  const guess = Date.UTC(c.y, c.m - 1, c.d);
  return guess - tzOffsetMs(guess, tz);
}

function relativeDefaultFrom(sample: string, type: ApiParamType, today: Date, tz: string): string {
  const sampled = parseSample(sample, type, tz);
  if (!sampled) return 'yesterday';
  const days = Math.round((today.getTime() - sampled.getTime()) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days > 1) return `${days}d_ago`;
  return 'today';
}

/** sample → 它所代表日期的【本地午夜 Date】(与 today 同在本地帧,天数差才准)。
 *  文本型直接取日期部分;unix 型按平台 tz 解读那个瞬间落在哪个民用日。 */
function parseSample(s: string, type: ApiParamType, tz: string): Date | null {
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return new Date(s + 'T00:00:00');
  }
  if (type === 'date_slash' && /^\d{4}\/\d{2}\/\d{2}$/.test(s)) {
    return new Date(s.replace(/\//g, '-') + 'T00:00:00');
  }
  if (type === 'date_yyyymmdd' && /^\d{8}$/.test(s)) {
    return new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00`);
  }
  if (type === 'date_unix_ms' && /^\d{13}$/.test(s)) {
    return civilDateInTz(new Date(parseInt(s, 10)), tz);
  }
  if (type === 'date_unix_s' && /^\d{10}$/.test(s)) {
    return civilDateInTz(new Date(parseInt(s, 10) * 1000), tz);
  }
  if (type === 'date_with_time' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(s)) {
    return new Date(s.slice(0, 10) + 'T00:00:00');
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────
// 默认值解析（"yesterday" → "2026-05-14"）
// ─────────────────────────────────────────────────────────────────────

export function resolveValues(
  params: ApiParam[],
  userValues: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of params) {
    const expr = userValues[p.name]?.trim() || p.default;
    // Always emit canonical YYYY-MM-DD; applyValuesToChains re-parses and
    // re-formats per patch (so the same begin_date can be 20260501 in filename
    // but 2026/05/01 in req_json_str).
    out[p.name] = formatForType(resolveExpression(expr), 'date');
  }
  return out;
}

export function resolveExpression(expr: string, tz: string = platformTz()): Date {
  // "今天"锚定平台时区(默认 Asia/Shanghai),不看 OS 本地时区。返回的 Date 是平台民用
  // 日期的【本地午夜】——其 local getter 读回即平台年月日,formatForType 的 date 串分支无需改。
  const today = civilDateInTz(new Date(), tz);
  if (expr === 'today') return today;
  if (expr === 'yesterday') return addDays(today, -1);
  const ago = expr.match(/^(\d+)d_ago$/);
  if (ago) return addDays(today, -parseInt(ago[1], 10));
  if (/^\d{4}-\d{2}-\d{2}$/.test(expr)) return new Date(expr + 'T00:00:00');
  if (/^\d{4}\/\d{2}\/\d{2}$/.test(expr)) return new Date(expr.replace(/\//g, '-') + 'T00:00:00');
  if (/^\d{8}$/.test(expr)) {
    return new Date(`${expr.slice(0, 4)}-${expr.slice(4, 6)}-${expr.slice(6, 8)}T00:00:00`);
  }
  return addDays(today, -1);
}

function formatForType(d: Date, type: ApiParamType, sample?: string, tz: string = platformTz()): string {
  // d 携带的是【平台民用日期】(以本地午夜编码);date 串分支用 local getter 读回即平台年月日。
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  switch (type) {
    case 'date': return `${yyyy}-${mm}-${dd}`;
    case 'date_slash': return `${yyyy}/${mm}/${dd}`;
    case 'date_yyyymmdd': return `${yyyy}${mm}${dd}`;
    case 'date_unix_ms': {
      // 目标日的【平台时区午夜】为基(不是 OS 本地午夜);保留 sample 的当日时刻偏移:
      // begin_time 多为 00:00:00、end_time 为 23:59:59 —— 同脚本不同 patch 各带各的偏移。
      const c: CivilParts = { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
      let timeOfDayMs = 0;
      if (sample && /^\d{13}$/.test(sample)) {
        const sMs = parseInt(sample, 10);
        timeOfDayMs = sMs - zonedMidnightMs(civilPartsInTz(new Date(sMs), tz), tz);
      }
      return String(zonedMidnightMs(c, tz) + timeOfDayMs);
    }
    case 'date_unix_s': {
      // 同 ms,秒级。Shopee begin=00:00:00、end=23:59:59——替换时保留该偏移,午夜锚平台时区。
      const c: CivilParts = { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
      let timeOfDayS = 0;
      if (sample && /^\d{10}$/.test(sample)) {
        const sSec = parseInt(sample, 10);
        timeOfDayS = sSec - Math.floor(zonedMidnightMs(civilPartsInTz(new Date(sSec * 1000), tz), tz) / 1000);
      }
      return String(Math.floor(zonedMidnightMs(c, tz) / 1000) + timeOfDayS);
    }
    case 'date_with_time': {
      // Preserve the time-of-day suffix from the sample: begin is recorded as
      // "2026-05-12 00:00:00" (start of day), end as "2026-05-15 23:59:59" (end of
      // day). Swap only the leading YYYY-MM-DD; keep " HH:MM:SS" or "THH:MM:SS"
      // verbatim from sample so server's range semantics stay correct.
      const newDate = `${yyyy}-${mm}-${dd}`;
      if (sample && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(sample)) {
        return newDate + sample.slice(10);
      }
      return newDate + ' 00:00:00';
    }
  }
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

// ─────────────────────────────────────────────────────────────────────
// 注入：把解析后的值写回 chain.submit.bodyText 和/或 chain.{submit,final}.url
// ─────────────────────────────────────────────────────────────────────

/** Re-parse a YYYY-MM-DD display string to a Date so we can re-format per-patch. */
function reparseDisplayDate(s: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s + 'T00:00:00');
  // Fallback: try resolveExpression (handles literal + relative forms)
  return resolveExpression(s);
}

export function applyValuesToChains(
  chains: ApiChain[],
  params: ApiParam[],
  values: Record<string, string>
): ApiChain[] {
  if (params.length === 0) return chains;

  // Shallow copy each chain; mutate copies only.
  const out: ApiChain[] = chains.map(c => ({ ...c, submit: c.submit ? { ...c.submit } : undefined, final: { ...c.final } }));

  // 1. Apply JSON body patches per chain. Format per param.type — if the body
  //    field was originally YYYYMMDD (e.g. some 小红书 endpoints), we must
  //    inject YYYYMMDD, not the canonical YYYY-MM-DD that `values` carries.
  const bodyByChain = new Map<number, ApiParam[]>();
  for (const p of params) {
    if (p.paths.length === 0) continue;
    const arr = bodyByChain.get(p.chainIndex) ?? [];
    arr.push(p);
    bodyByChain.set(p.chainIndex, arr);
  }
  // 收敛条件用：哪些 chain 的 submit body 里真的落了日期 patch（见下面第 3 步）。
  const bodiesWithDatePatch = new Set<number>();
  for (const [ci, ps] of bodyByChain) {
    const chain = out[ci];
    if (!chain.submit?.bodyText) continue;
    let body: unknown;
    try {
      body = JSON.parse(chain.submit.bodyText);
    } catch {
      // 非 JSON = form-urlencoded 体（检测端同判）→ 字符串级替换，保原编码形态
      const patched = applyFormBodyPatches(chain.submit.bodyText, ps, values);
      if (patched !== chain.submit.bodyText) {
        chain.submit = { ...chain.submit, bodyText: patched };
        bodiesWithDatePatch.add(ci);
      }
      continue;
    }
    for (const p of ps) {
      if (values[p.name] === undefined) continue;
      const date = reparseDisplayDate(values[p.name]);
      const v = formatForType(date, p.type, p.sample);
      // unix 秒/毫秒原 body 里是 number 类型——写回也要是 number，不然
      // 拼多多 task/add 收到 `"groupStartTime":"1779425248"` 字符串会拒绝
      const inj: string | number = (p.type === 'date_unix_s' || p.type === 'date_unix_ms')
        ? Number(v)
        : v;
      // form: 前缀是 form 体标记，不是 JSON pointer——body 是 JSON 时不该出现，防御跳过
      for (const ptr of p.paths) {
        if (ptr.startsWith(FORM_PATH_PREFIX)) continue;
        setByPointer(body, ptr, inj);
        bodiesWithDatePatch.add(ci);
      }
    }
    chain.submit = { ...chain.submit, bodyText: JSON.stringify(body) };
  }

  // 2. Apply URL patches per request URL — each patch formats with its own type
  //    (so e.g. filename gets YYYYMMDD while req_json_str gets YYYY/MM/DD).
  interface UrlMutation { patch: UrlPatch; param: ApiParam }
  const urlByReq = new Map<string, UrlMutation[]>();
  for (const p of params) {
    if (!p.urlPatches?.length) continue;
    if (values[p.name] === undefined) continue;
    for (const patch of p.urlPatches) {
      const key = `${p.chainIndex}::${patch.target}`;
      const arr = urlByReq.get(key) ?? [];
      arr.push({ patch, param: p });
      urlByReq.set(key, arr);
    }
  }
  // 收敛条件用：哪些 (chain, submit|final) 的 URL 里真的落了日期 patch（见下面第 3 步）。
  const urlsWithDatePatch = new Set<string>();
  for (const [key, mutations] of urlByReq) {
    const [ciStr, target] = key.split('::') as [string, 'submit' | 'final'];
    const ci = parseInt(ciStr, 10);
    const chain = out[ci];
    const req = chain[target];
    if (!req) continue;
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      continue;
    }
    // Group mutations by queryParam → apply in reverse position order to a single string.
    // Lengths within one (param, queryParam) are uniform; length differences across
    // params in the same value are unlikely with current detectors (filename ≠ req_json_str).
    const byParam = new Map<string, UrlMutation[]>();
    for (const m of mutations) {
      const arr = byParam.get(m.patch.queryParam) ?? [];
      arr.push(m);
      byParam.set(m.patch.queryParam, arr);
    }
    for (const [qp, ms] of byParam) {
      const orig = url.searchParams.get(qp);
      if (orig === null) continue;
      urlsWithDatePatch.add(key);
      ms.sort((a, b) => b.patch.start - a.patch.start);
      let next = orig;
      for (const m of ms) {
        const date = reparseDisplayDate(values[m.param.name]);
        const formatted = formatForType(date, m.patch.type ?? m.param.type, m.param.sample);
        next = next.slice(0, m.patch.start) + formatted + next.slice(m.patch.end);
      }
      url.searchParams.set(qp, next);
    }
    chain[target] = { ...req, url: url.toString() };
  }

  // 3. 「模式标记 × 日期区间」联动修复——平台前端在改日期的同时会改一个跟区间
  //    耦合的**模式标记**：小红书千帆放 submit body（`timeUnit`：多天 SUMMARY /
  //    单天 DAY），1688 生意参谋放下载 URL 的 query（`dateType`：单天 day /
  //    7 天 recent7 / 30 天 recent30）。录制时冻住的是录制那次的标记；AI 换了
  //    日期跨度而标记不动 → 两者自相矛盾 → 平台忽略日期、返空或返文本。
  //
  //    🔴 收敛条件（防误伤，唯一开关）：只在**同一个 body / 同一个 URL 里既落了
  //    日期 patch、又有模式标记**时才动手。只有日期没标记 → 不动；只有标记但日期
  //    没被 patch 到这里 → 不动。行为与改造前对齐：千帆的 begin/end 就 patch 在
  //    那个 body 里，所以老路径照旧命中。
  const range = rangeInfo(params, values);
  for (const ci of bodiesWithDatePatch) {
    const chain = out[ci];
    if (!chain.submit?.bodyText) continue;
    let body: unknown;
    try { body = JSON.parse(chain.submit.bodyText); } catch { continue; }
    const flipped: string[] = [];
    rewriteModeMarkersInPlace(body, '', range, flipped);
    if (flipped.length > 0) {
      console.log(`[api-params] chain ${ci} body 模式标记联动 (${describeRange(range)}):`, flipped.join('; '));
      chain.submit = { ...chain.submit, bodyText: JSON.stringify(body) };
    }
  }
  for (const key of urlsWithDatePatch) {
    const [ciStr, target] = key.split('::') as [string, 'submit' | 'final'];
    const ci = parseInt(ciStr, 10);
    const req = out[ci][target];
    if (!req) continue;
    const rewritten = rewriteModeMarkersInUrl(req.url, range);
    if (rewritten) {
      console.log(`[api-params] chain ${ci} ${target} URL 模式标记联动 (${describeRange(range)}):`, rewritten.flipped.join('; '));
      out[ci][target] = { ...req, url: rewritten.url };
    }
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────
// 模式标记 × 日期区间联动（原「单天 granularity 收缩」的通用版）
// ─────────────────────────────────────────────────────────────────────

/** 哪些 param.name 算「区间起点 / 终点」。case-insensitive 匹配。 */
const BEGIN_NAME_PATTERNS = [/^begin(_date)?$/i, /^start(_date)?$/i, /^(date_)?from$/i, /^date_start$/i];
const END_NAME_PATTERNS = [/^end(_date)?$/i, /^(date_)?to$/i, /^until$/i, /^date_end$/i];

/** 哪些字段名 / query key 算「模式标记」。保守一点，只匹配明显语义。
 *  故意**不收** `period` / `cycle` 这类泛名——它们在业务字段里太常见，
 *  加进来会把词表收缩（SUMMARY→DAY）的误伤面一起放大。 */
const GRANULARITY_KEY_PATTERNS = [
  /^time[_-]?unit$/i,         // xhs 千帆 timeUnit
  /^date[_-]?unit$/i,
  /^stat[_-]?unit$/i,
  /^aggregation[_-]?type$/i,
  /^granularity$/i,
  /^interval$/i,
  /^time[_-]?range[_-]?type$/i,
  /^date[_-]?type$/i,         // 1688 生意参谋 dateType=day / recent7 / recent30
  /^date[_-]?range[_-]?type$/i,
];

/** 「比 DAY 更粗」的粒度值——单天范围下要被收缩。
 *  大写 → 大写 DAY；小写 → 小写 day；其他原样不动。 */
const SHRINK_TO_DAY: Record<string, string> = {
  SUMMARY: 'DAY', summary: 'day',
  TOTAL: 'DAY', total: 'day',
  WEEK: 'DAY', week: 'day',
  MONTH: 'DAY', month: 'day',
  QUARTER: 'DAY', quarter: 'day',
  YEAR: 'DAY', year: 'day',
};

/** 「带天数的相对区间标记」：recent30 / last7 / near30。N = 含首尾的天数
 *  （1688 实测：recent30 ↔ 2026-07-07|2026-08-05、recent7 ↔ 2026-07-30|2026-08-05）。 */
const RELATIVE_SPAN_RE = /^(recent|last|near)(\d{1,4})$/i;

interface RangeInfo {
  /** begin === end（字符串相等，沿用改造前的判据，不要求可解析） */
  singleDay: boolean;
  /** 区间实际天数（含首尾）；begin/end 缺失或非 YYYY-MM-DD 时为 null */
  spanDays: number | null;
}

function describeRange(r: RangeInfo): string {
  return r.spanDays !== null ? `span=${r.spanDays}d` : r.singleDay ? 'single-day' : 'span=?';
}

function rangeInfo(params: ApiParam[], values: Record<string, string>): RangeInfo {
  let beginVal: string | undefined;
  let endVal: string | undefined;
  for (const p of params) {
    const v = values[p.name];
    if (v === undefined) continue;
    if (BEGIN_NAME_PATTERNS.some(re => re.test(p.name))) beginVal = v;
    else if (END_NAME_PATTERNS.some(re => re.test(p.name))) endVal = v;
  }
  if (beginVal === undefined || endVal === undefined) return { singleDay: false, spanDays: null };
  let spanDays: number | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(beginVal) && /^\d{4}-\d{2}-\d{2}$/.test(endVal)) {
    const b = Date.UTC(+beginVal.slice(0, 4), +beginVal.slice(5, 7) - 1, +beginVal.slice(8, 10));
    const e = Date.UTC(+endVal.slice(0, 4), +endVal.slice(5, 7) - 1, +endVal.slice(8, 10));
    const diff = Math.round((e - b) / 86_400_000);
    if (diff >= 0) spanDays = diff + 1;
  }
  return { singleDay: beginVal === endVal, spanDays };
}

/** 给一个模式标记值算出「跟当前区间匹配」的新值；返回 null = 不动。
 *  两条规则，互斥：
 *   ① 相对区间标记（recent30）→ 按实际天数改写；1 天写成 day（1688 目标页
 *      用的就是 dateType=day，没有 recent1）。
 *   ② 词表粒度（SUMMARY/WEEK/…）→ 只在单天时收缩到 DAY，与改造前逐字一致。
 *  反向（录的是 day、要拉多天）**故意不处理**：从 "day" 推不出该平台多天用
 *  recentN 还是 week，瞎猜比不动更危险。 */
function rewriteModeValue(v: string, range: RangeInfo): string | null {
  const rel = RELATIVE_SPAN_RE.exec(v);
  if (rel) {
    if (range.spanDays === null) return null;
    if (range.spanDays === 1) {
      const day = /^[A-Z]+$/.test(rel[1]) ? 'DAY' : 'day';
      return day === v ? null : day;
    }
    const next = `${rel[1]}${range.spanDays}`;
    return next === v ? null : next;
  }
  if (range.singleDay && SHRINK_TO_DAY[v] !== undefined) return SHRINK_TO_DAY[v];
  return null;
}

function rewriteModeMarkersInPlace(node: unknown, path: string, range: RangeInfo, flipped: string[]): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      rewriteModeMarkersInPlace(node[i], `${path}/${i}`, range, flipped);
    }
    return;
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      const childPath = `${path}/${encodePointerSegment(k)}`;
      if (typeof v === 'string' && GRANULARITY_KEY_PATTERNS.some(re => re.test(k))) {
        const next = rewriteModeValue(v, range);
        if (next !== null) {
          obj[k] = next;
          flipped.push(`${childPath}: "${v}"→"${next}"`);
          continue;
        }
      }
      rewriteModeMarkersInPlace(v, childPath, range, flipped);
    }
  }
}

/** URL query 里的模式标记联动。返回 null = 一个字没改（调用方就不碰 URL，
 *  避免无谓的 URL 归一化重编码）。 */
function rewriteModeMarkersInUrl(rawUrl: string, range: RangeInfo): { url: string; flipped: string[] } | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  const flipped: string[] = [];
  for (const [k, v] of [...url.searchParams]) {
    if (isSignatureParam(k)) continue;
    if (!GRANULARITY_KEY_PATTERNS.some(re => re.test(k))) continue;
    const next = rewriteModeValue(v, range);
    if (next === null) continue;
    url.searchParams.set(k, next);
    flipped.push(`${k}: "${v}"→"${next}"`);
  }
  if (flipped.length === 0) return null;
  return { url: url.toString(), flipped };
}

// ─────────────────────────────────────────────────────────────────────
// JSON Pointer (RFC 6901)
// ─────────────────────────────────────────────────────────────────────

function encodePointerSegment(s: string): string {
  return s.replace(/~/g, '~0').replace(/\//g, '~1');
}

function decodePointerSegment(s: string): string {
  return s.replace(/~1/g, '/').replace(/~0/g, '~');
}

function setByPointer(root: unknown, pointer: string, value: string | number): void {
  if (!pointer.startsWith('/')) return;
  const parts = pointer.slice(1).split('/').map(decodePointerSegment);
  let cur: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur === null || cur === undefined) return;
    const seg = parts[i];
    if (Array.isArray(cur)) {
      cur = cur[parseInt(seg, 10)];
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return;
    }
  }
  const last = parts[parts.length - 1];
  if (Array.isArray(cur)) {
    cur[parseInt(last, 10)] = value;
  } else if (cur !== null && typeof cur === 'object') {
    (cur as Record<string, unknown>)[last] = value;
  }
}

/** 从字符串里抠出所有日期 token，归一化成 YYYY-MM-DD（覆盖 YYYY-MM-DD / YYYY/MM/DD / YYYYMMDD）。
 *  YYYYMMDD 用前后非数字边界 + 合法年月日校验，避免把 taskId / 时间戳的数字段误当日期。 */
export function extractDatesNormalized(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/(\d{4})[-/](\d{2})[-/](\d{2})/g)) {
    out.push(`${m[1]}-${m[2]}-${m[3]}`);
  }
  for (const m of s.matchAll(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g)) {
    const y = +m[1], mo = +m[2], d = +m[3];
    if (y >= 2020 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      out.push(`${m[1]}-${m[2]}-${m[3]}`);
    }
  }
  return out;
}

/** 检测 API replay 是否拉到了「旧数据」：下载文件名/URL 里出现了比请求**更旧**的日期。
 *  京东这类 submit 不回 taskId、重放抓到旧任务的场景——文件名带 _2026-06-02_2026-06-02_，
 *  但请求的是 2026-06-05（02 比 05 旧）→ 判 stale，调用方当失败处理 + 回退 click / 京东兜底。
 *
 *  关键：只认「更旧」，不认「不一样」。有些平台（天猫 sycm 自定义取数）文件名用的是
 *  **生成时间戳**（永远是今天 20260607），数据日期藏在文件内「统计日期」列里。这种文件名
 *  日期比请求**更新**，不是旧数据——按「不一样就拦」会把正确导出误杀。所以只在「拿到了
 *  比请求最早日期更旧的日期」时才报。 */
export function detectStaleExport(
  resolvedValues: Record<string, string>,
  urlOrName: string
): { requested: string[]; found: string[] } | null {
  const requested = [...new Set(Object.values(resolvedValues).filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)))];
  if (requested.length === 0) return null;
  const found = [...new Set(extractDatesNormalized(urlOrName))];
  if (found.length === 0) return null;
  if (found.some((d) => requested.includes(d))) return null;
  // 日期已归一化成 YYYY-MM-DD，字典序 = 时间序。只有「拿到的日期比请求的最早日期更旧」才算 stale。
  const earliestRequested = [...requested].sort()[0];
  if (found.some((d) => d < earliestRequested)) return { requested, found };
  return null;
}

/** 从**平台给的文件名**里抠日期 token。比 extractDatesNormalized 多认 `_` 分隔
 *  （Shopee `...2026_05_13-2026_05_16.csv`），且与 filename-date.ts 同样的优先级：
 *  带分隔符的形式优先，抠不到才退到紧凑 8 位。只给 detectStaleDelivery 用，
 *  不动 extractDatesNormalized（detectStaleExport 还在用它）。 */
function datesInDeliveredName(name: string): string[] {
  const out: string[] = [];
  const ok = (y: string, m: string, d: string) =>
    +y >= 2020 && +y <= 2030 && +m >= 1 && +m <= 12 && +d >= 1 && +d <= 31;
  for (const m of name.matchAll(/(?<!\d)(\d{4})[-_/](\d{2})[-_/](\d{2})(?!\d)/g)) {
    if (ok(m[1], m[2], m[3])) out.push(`${m[1]}-${m[2]}-${m[3]}`);
  }
  if (out.length > 0) return out;
  for (const m of name.matchAll(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g)) {
    if (ok(m[1], m[2], m[3])) out.push(`${m[1]}-${m[2]}-${m[3]}`);
  }
  return out;
}

/** 「拉到旧数据」检测——**证据只用产物那一侧**：平台自己给的下载文件名
 *  （Chrome 从 Content-Disposition 拿到、还没被我们改名前的那个）。
 *
 *  为什么不能用请求 URL / 录制文件名当证据（2026-08-06 定性）：
 *   - **替换后的 URL** 必然含我们请求的日期 → `detectStaleExport` 的
 *     「found 里有一个等于 requested 就放行」提前 return null → 日期写在 URL 里的
 *     平台，这个保护等于没有；
 *   - **录制时的文件名**（`chain.downloadFilename`）带的是**录制那天**的日期，
 *     它证明不了这次拿到了什么。拿它当证据 = 每次换日期跑都报「旧数据」。
 *     真实反例：1688 用户 08-05 那次，录制名写着 2026-05-30_2026-05-30，
 *     但平台**真给的**文件名是 `..._2026-08-04_2026-08-04.xls`（= 请求的 end_date），
 *     那次其实拿对了数据 —— 按录制名判就是一次误报。
 *
 *  🔴 判据（宁可漏判，不可误判，四道闸全过才报）：
 *   ① 平台文件名里得有 **≥2 个日期 token**——只有一个多半是「生成时间戳」
 *      （天猫自定义取数就是这种），不是数据区间；
 *   ② 任一日期正好等于我们请求的某个日期 → 放行；
 *   ③ 任一日期落在请求区间 [最早, 最晚] 之内 → 放行（30 天区间里平台用中间某天命名）；
 *   ④ **每一个**日期都比请求的最早日期还旧 → 才判 stale。比请求**更新**的日期
 *      （生成时间戳）永远不算 —— 与 detectStaleExport 同一条老规矩。 */
export function detectStaleDelivery(
  resolvedValues: Record<string, string>,
  deliveredName: string
): { requested: string[]; found: string[] } | null {
  const requested = [...new Set(Object.values(resolvedValues).filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)))].sort();
  if (requested.length === 0) return null;
  // ≥2 个 token 按**原始个数**算：`..._2026-05-30_2026-05-30.xls` 是一对起止
  // （去重后只剩一个），仍然是数据区间，不是生成时间戳。
  const raw = datesInDeliveredName(deliveredName || '');
  if (raw.length < 2) return null;
  const found = [...new Set(raw)];
  if (found.some((d) => requested.includes(d))) return null;
  const lo = requested[0];
  const hi = requested[requested.length - 1];
  if (found.some((d) => d >= lo && d <= hi)) return null;
  if (found.every((d) => d < lo)) return { requested, found };
  return null;
}

// ─── 京东商智下载中心异步导出：识别 + 取下载中心 URL + 取报表日期（纯函数，可单测） ───

/** 京东商智下载中心模式：submit 在 szgateway.jd.com + poll 是 /downloadCenter/getFileLink。
 *  注意 host 要解析出来判（URL 里 host 前是 `/` 不是 `.`，别用 (?:^|\.) 锚点——那是 bug）。 */
export function isJdDownloadCenterChain(chain: { submit?: { url: string }; polls?: { url: string }[] }): boolean {
  let host = '';
  try { host = new URL(chain.submit?.url ?? '').host; } catch { /* 不是合法 URL */ }
  const pollUrl = chain.polls?.[0]?.url ?? '';
  return /(?:^|\.)szgateway\.jd\.com$/i.test(host) && /\/downloadCenter\/getFileLink\b/.test(pollUrl);
}

/** 京准通(jzt.jd.com)效果报表异步导出：submit 在 jzt-api.jd.com 的 /downloadData，
 *  poll 是 atoms-api/jzt-api 的 /reportInfo/list（列表）。识别出来走 jzt 专用流（复用已开 tab、
 *  绕开 SPA reload 超时）。和 isJdDownloadCenterChain 是平行的平台分支。 */
export function isJztReportChain(chain: { submit?: { url: string }; polls?: { url: string }[] }): boolean {
  let host = '', path = '';
  try { const u = new URL(chain.submit?.url ?? ''); host = u.host; path = u.pathname; } catch { /* 非法 URL */ }
  const isJztSubmit = /(?:^|\.)jzt-api\.jd\.com$/i.test(host) && /\/downloadData$/.test(path);
  const hasListPoll = (chain.polls ?? []).some(p => /\/reportInfo\/list\b/.test(p.url ?? ''));
  return isJztSubmit && hasListPoll;
}

/** 天猫生意参谋「自定义取数」：submit 在 sycm.taobao.com 的 /lyone/fetchData/createReport。
 *  这条链的下载文件名是**生成时间戳**（录制当天），数据日期只在 xlsx 内「统计日期」列——
 *  文件名/URL 里没有数据日期，所以 detectStaleExport 对它必然误报（录制时冻结的旧时间戳
 *  永远比未来请求日期旧 → 被当 stale 误杀正确导出）。识别出来 → 跳过 stale 检测。
 *  自动更新锁死（isAutoUpdate=1）的滥用已在 runScript 上游被 isSycmAutoUpdateLocked 拦。 */
export function isSycmFetchDataChain(chain: { submit?: { url: string } }): boolean {
  let host = '', path = '';
  try { const u = new URL(chain.submit?.url ?? ''); host = u.host; path = u.pathname; } catch { /* 非法 URL */ }
  return /(?:^|\.)sycm\.taobao\.com$/i.test(host) && /\/lyone\/fetchData\/createReport/.test(path);
}

/** 从录制步骤里找下载中心页面 URL（点击重放在那一页录过的 frameUrl）。
 *  参数收宽到 unknown[]：Step 是联合类型，WaitStep 没 frameUrl，内部安全取。 */
export function downloadCenterUrlFromSteps(steps: readonly unknown[]): string | null {
  for (const s of steps) {
    const f = (s as { frameUrl?: string }).frameUrl;
    if (f && /reports?-center\/download-center/.test(f)) return f;
  }
  return null;
}

/** 报表日期 = 解析后的 begin/start 日期（不是 compare 对比区间）。 */
export function pickReportDate(resolved: Record<string, string>): string | null {
  for (const [k, v] of Object.entries(resolved)) {
    if (/begin|start/i.test(k) && !/compare/i.test(k) && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  }
  for (const v of Object.values(resolved)) if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  return null;
}
