# webXport · STATUS

> 本文件 = Carl 确认过的当前状况 + 待办。规则:Buddy 每次干完活、经 Carl sign-off 后回写这里;读项目进度先读这里 + git log。

## 🤝 worker 交接(2026-07-23,C+B 加固实现+发版 worker · ✅ 0.3.49 已发布生产)

**Carl 拍板发版带 (C) 时区锚定 + (B) 万相台 findPage 按日期选行两项加固。协调者独立核验通过(tsc 0 / vitest 231-231 / no-op diff / zip sha256 / B 门控)→ GO → 0.3.49 已上生产、外网验证全绿、`08c3a07` 已合进 main。**

**(C) 日期滚动锚定平台时区(默认 Asia/Shanghai),不再看 OS 本地时区**
- `src/shared/rules.ts`:RuleSet 加**可选** `platformTimeZone`(默认 `Asia/Shanghai`);validateRuleSet 宽松(老远程规则没这字段 → 回退默认,向后兼容);fixture `test/fixtures/rules-2026-07-16.1.json` 同步加该字段(零漂移测试要求 fixture==DEFAULT_RULES)。
- `src/background/api-params.ts`:新增时区助手 `platformTz/civilPartsInTz/civilDateInTz/tzOffsetMs/zonedMidnightMs`(全走 `Intl.DateTimeFormat({timeZone})`,与 OS 无关)。改 `resolveExpression`(今天/昨天/Nd_ago 锚平台时区)、`formatForType`(unix 型午夜锚平台时区,date 串分支**零改**——`resolveExpression` 返回的 Date 携带平台民用日期、local getter 读回即平台年月日)、`groupIntoParams`/`relativeDefaultFrom`/`parseSample`(录制期 offset 标签同锚)。删掉不再用的 `startOfDay`。
- 🔴 **no-op 保证**:对本就在北京时区的机器,`civilDateInTz==旧 startOfDay`、`zonedMidnightMs==旧本地午夜` → 逐字节一致,不打坏 Carl 现在已跑通的 alimama/生意参谋。
- `resolveExpression` 仍返回 Date(App.tsx:2273 预览在用),契约不变。

**(B) 万相台 findPage LIST 形态按报表日期选行兜底**
- `src/background/url-extractor.ts` 加 `pickListRowUrlByDate`(按 name/file/title 里的报表日期挑行取 URL,挑不到→null);`src/background/api-replay.ts` 的 `inTabReplay` 字面复制同名函数 + 在**仅** taskId 认不出 && poll 是 alimama findPage(host+path 双闸)时启用,挑不到就继续轮询、绝不退回抓旧行。**Carl 实测的 per-taskId 链走 `if(taskId)` 分支,完全不触碰。**

**验收**:`tsc -b --noEmit` 0 error;`npx vitest run` **231/231**(219 基线 + 新增 12:date-tz×6 / findpage-rowpick×6);`npm run build` 干净(76 modules,dist 产出正常)。TZ 关键断言实测过:①「瞬间 2026-07-22T02:00Z(北京 07-22 白天 / 美西还 07-21)→ yesterday 解析成 `2026-07-21`(北京昨天),不是美西的 `2026-07-20`」②「不变式:resolveExpression('today') 恒等于 Intl Asia/Shanghai 今天 → 北京机器上即 no-op」③ unix 型注入值 = 北京午夜。(B) 断言:findPage 两行(旧 07-10 / 新 07-20)→ 按日期挑到新行 URL、无匹配返 null、反例证明"抓第一条"会拿旧行、taskId 路径 findUrlForTask 不受影响。

**✅ 发版已完成(2026-07-23,协调者 GO 后执行)**:
- 扩展 **0.3.49 已上生产**。构建 = 干净 git worktree @ `08c3a07`(避开 stash@{0} 的 csrfId 实验),内层 manifest 0.3.49,zip 146156 bytes,**sha256 `c26b313f7382c4522502e7b0b22f650dbdefd679f60c9b6a6e23d42e589925e1`**。
- **外网验证全绿**:`https://webxport.cn/webxport-0.3.49.zip` 经 301 → `webxport.kaerai.club` 下载 **HTTP 200**,content-length 146156,**外网 sha256 与本地构建逐字节一致**;`https://webxport.cn/extension-version.json` latest=**0.3.49**、downloadUrl=…webxport-0.3.49.zip、changelog[0]=0.3.49/2026-07-23。
- **服务器只动两样**:① 上传 `/var/www/webxport-site/public/webxport-0.3.49.zip`;② patch `extension-version.json`(latest/downloadUrl/changelog,**改前备份 `extension-version.json.bak-0348`**);pm2 restart webxport-site(标准动作,让 Next 认新静态)。**`/api/rules` 未动**(platformTimeZone 是 bundled 可选字段,老远程规则缺它→扩展默认 Asia/Shanghai;下次发规则再带上)。**mcp-server 零改动 → 没 publish npm(0.3.5 不变)。license DB / 别的静态资源未碰。**
- **`08c3a07` 已 fast-forward 合进 main**(`git merge-base --is-ancestor 08c3a07 main` = YES)。branch `fix/tz-aware-date-and-alimama-findpage-rowpick` 保留。main 领先 origin 未 push(仓库无远程推送指令,留给 Carl)。
- 用户更新 = 手动(popup 顶部更新横幅 → 下载 zip → chrome://extensions 重装);无商店自动更新。**(C) 是 runtime 修复,存量脚本不用重录就受益(前提 apiParams 非空);apiParams=[] 的老脚本仍需按 (A) 重录。**

---

## 🤝 worker 交接(2026-07-22,one.alimama 日期不滚动诊断 worker · 只读诊断,零代码/零发版)

### ✅ RESOLVED(2026-07-22,Carl 用 webXport MCP 实测,证据=扩展运行日志)

**one.alimama 日期滚动 = 靠「重录 + 用户 OS 切北京时间」已解决,API 直连路径全绿,零改码。** 两次真跑(运行日志 submit req body 实证):
1. 传 begin/end/vs=07-20 → 实发 body `startTime/endTime/vsTime` 全=07-20(录制期原是 07-19/07-22)→ HTTP 200 → 新 taskId 21219768 → 取新文件。
2. 传 begin=07-11/end=07-14/vs=07-04 → 实发 `startTime:"2026-07-11"/endTime:"2026-07-14"/vsTime:"2026-07-04"` → 200 → 新 taskId 21219896 → 文件 2226 字节(>单天 1227,佐证多拉了天数)。

**三洞对这条 recording 的实测结论**:
- **(A) 冻结 = 已解**:新录制 `apiParams`=3 参(begin_date/end_date/vs_time),日志 `detected 3 API params` → **重录解锁,不需改码**(与诊断一致:检测逻辑本就对,病在录制期冻结)。
- **(B) 选行 = 不咬**:这条链实走 submit→**从 submit 响应提取新 taskId(`task_id=21219896`)substitute 进 poll `getDownloadUrl` URL**→OSS final,**根本不碰下载中心 findPage 旧列表** → 我担心的"抓旧行"在此链不发生。(诊断里 (B) 是基于 findPage LIST 形态的条件性风险,此 recording 走的是 per-taskId poll 形态,故豁免。)
- **(C) 时区 = 已回避**:用户已把 OS 切 Asia/Shanghai + 本次传显式日期,注入精确。诊断的 TZ-aware 根因成立,但**现降级为可选加固**。
- **csrfId**:submit 返 `ok:true`+新 taskId,当前 token 有效,未沉船。dateMode 经这次 API replay 成功应已 unknown→flexible。

**🔧 剩余 = 可选加固(pending Carl 拍板发不发版,均需 bump)**:
- **(C) TZ-aware 日期滚动**:锚 Asia/Shanghai 而非 OS 本地时区(改 `resolveExpression`/`formatForType`/`startOfDay`/`addDays`,建议给 `rules.ts` 加 `platformTimeZone` 字段默认 Asia/Shanghai)。价值 = 防用户切回美国时区 / 其他非北京时区用户 / 定时任务落错位窗。**runtime 修复,存量脚本不用重录就受益。**
- **(B) 万相台按日期选行兜底**:仅当某用户的 one.alimama recording 走的是 findPage LIST 形态(非本次的 per-taskId poll)才需要,类比 JD `pickTaskIdByDate`。低优先,遇到再做。

**下面是原始诊断记录(investigation trail,留档)** ↓↓↓

---

**症状(Carl 决定性确认)**:`one.alimama.com`(万相台)重放导出,日期**不往前滚**——每次拿到"录制那天"的固定数据。不空、不报错、不 403。

**⚠️ 先撤前一版结论**:formData 盲区假设**已被真 body 推翻**——Carl 抓的 `createDownLoadTask` 是 **JSON「Request Payload」**(走 `bodyText` 路,不是 formData)。真 body 顶层明文 ISO 日期:`startTime`/`endTime`="2026-07-19"、`vsTime`="2026-07-21";另有 `csrfId`/`loginPointId` 两个会话 token + `excelName` 带文件名戳 `20260722_232100`。

这是**两步异步链**(和 adstar 同型):**(A) 提交步** `createDownLoadTask.json`(带日期的 JSON)→ 异步生成;**(B) 取件步** 去「下载管理」列表(`bpcommon.alimama.com/commonapi/report/async/findPage.json` 这类 LIST 端点,见 `test/regression.test.ts:62`)→ 挑「生成成功」那条 → 下 OSS zip。两条腿都可能是洞。

### (A) 提交步日期滚动 —— **不是检测 bug,是"检测冻结在录制期"**

逐字跑 `walkBodyForDates`(`api-params.ts:172-219`)过真 body,检测**今天在 0.3.48 上是对的**:
- `startTime`"2026-07-19" → `matchWholeDateString` 整值匹配(`api-params.ts:241-250`)→ `canonicalRoleFromFieldName('startTime')`→`begin_date`(`:406-428`);`endTime`→`end_date`;`vsTime`"2026-07-21"→自成一参 `vs_time`。**3 个可滚参数,值不同不影响**——每参各算各的相对 default(`relativeDefaultFrom`,`:453-461`),**无"共享 offset"约束**(推翻协调者观察#2)。
- `excelName` 的 `20260722_232100`**不会误判**:body 里只跑 `matchWholeDateString`(锚 `^…$` 整值),子串扫描(`findDateSubstrings`)**只对 URL query 生效**、不碰 body 字符串(`collectUrlHits` vs `collectBodyHits`)→ 推翻观察#5。
- 数字(`offset`/`pageSize`/`effectEqual`)被 `looksLikeDateField` 门控挡掉(`:193-230`);`startTime==endTime` 单日只影响注入期 granularity 收缩(`:693-706`)、不影响检测/mode → 推翻观察#3。
- `computeDateMode`(`date-mode.ts:63-87`)**从不看日期值/offset**,只看 `mode==='api' && apiParams.length` / 相对按钮 / apiParams 有无。所以 vsTime/单日/excelName **无法**把它搅成 fixed。**唯二**判 fixed 的路:① `apiParams` 空(`:80`);② 历史 run 走的是 click/click_fallback(`:86`)。

→ **根因收敛成 (b):`script.apiParams` 在录制期一次性算死存库(`index.ts:300`),runner 只读存好的(`runner.ts:374-379`)。** 两个变体,靠"脚本存的 apiParams + 最近 run 的 mode"二选一:
- **(b1)** 存的 `apiParams=[]` → `applyValuesToChains` 空转(`api-params.ts:591`)→ API replay 原样重发录制日期 → 静默旧数据(csrfId 还有效所以 200,无 403)。
- **(b2)** `apiParams` 有值但 API replay 反复失败 → click_fallback 成功、复刻录制期日历选择 → `mode=click_fallback` → `computeDateMode`=fixed(`:86`)→ 静默旧数据。
- 🔴 **结构隐患(两变体都戴):录制 JSON body 里 baked 了 `csrfId`/`loginPointId` = 会话 token。** 重放原样重发(`applyValuesToChains` 只碰日期字段;**没有任何代码刷 body 内的 csrfId**——`api-replay.ts:22-32/409-429` 的 MAIN-world+$.ajax csrfId 刷新是给**拦截器签 header** 的,是否覆盖"body 里已存在的 csrfId 字段"未验)。token 若轮换 → submit 被拒 → 掉 click fallback → 又是 fixed。**即使重录修好(A)检测,csrfId-in-body 仍可能把 API 路打死。必须实测。**

### (B) 取件步选行 —— **万相台没有按日期选行的逻辑,只靠 taskId 匹配**

取件是 LIST 端点(findPage),列表里全是历史任务(Carl 截图:2 条都是旧文件)。api-replay 选行:`taskId` 命中就 `findUrlForTask` 按 taskId 挑那条(`api-replay.ts:993-1001`);`taskId` 为空就 `findDownloadableUrl` **抓列表里第一个能下的 URL = 很可能是旧行**。
- **按日期选行的 `pickTaskIdByDate` 是京东专属**,`jdTaskListUrl` 只认 `/downloadCenter/getFileLink`(`api-replay.ts:603-655`,`url-extractor.ts:207-212`)。**万相台无对应物** → 一旦 `createDownLoadTask` 响应的新 taskId 没被提取到(或 findPage 行不带同 taskId),取件步就会**下到旧行** = 第二个洞,独立于(A)。
- 还需确认链**没断成孤立单步**:若录制时"下载"是在下载中心手动点(SPA hash 切换)、getDownloadUrl/findPage 没进同一 capture 窗 → chain 可能只有 submit + 合成的旧 OSS final(短 TTL 签名)→ 退化重放录制原值。

### (C) OS 时区 ≠ 平台时区 —— **独立的合谋根因,且是 runtime bug**

**Carl 的电脑 OS 时区设成美国。webXport 的整套日期引擎零时区处理,全用 `new Date()` + 本地 getter(=OS 时区)算"今天/昨天"。** grep 实证:`api-params.ts` 里 `new Date()`/`getFullYear`/`getMonth`/`getDate` 全是**本地时区**,**无一处** `timeZone`/`Asia/Shanghai`/`getUTC`/`getTimezoneOffset`(整仓日期路 grep 归零)。关键坐标:
- 运行时解析(**真正把"昨天"变成具体日期的地方**)`resolveExpression`(`api-params.ts:504-516`):`const now = new Date()` → `addDays(startOfDay(now), -1)`;`startOfDay`(`:567-569`)、`addDays`(`:571-573`)全用本地 getter → 算出的是 **US 民用日期**。
- 输出格式化 `formatForType`(`:518-521` 的 `d.getFullYear/getMonth/getDate`;unix 型 `:533-537/546-550` 的本地 midnight)→ 同样 US 框。
- 录制期 offset 标签 `groupIntoParams` today(`:373`)+ `relativeDefaultFrom`(`:453-461`)+ `parseSample`(`:463-483`)也全本地 → 录制机在美国时,连"这个 sample 算昨天还是 2d_ago"的默认标签都可能错一格。

**错位量化**:北京(UTC+8,无 DST)领先美西 ~15h。北京 `07-22 白天`(约 00:00–15/16:00 窗口)时,US OS 日期还停在 `07-21`。于是 webXport 的"昨天" = `US_today − 1` = 北京 `昨天 − 1` = **比平台的 n-1 又老一天**。→ 就算滚动逻辑全对,也会去 alimama 要**错误的更旧那天** → 拿到真实但错日的数据 = 症状"抓不到正确 n-1"的一部分。**定时任务尤其中招**(常在北京上午/美西前夜触发,正落错位窗)。请求的是"合法但更旧"的日期 → 服务器返那天真数据 → 表现成"卡在旧日期、不报错",和 (A)/(B) 症状叠加、难分辨。

**关键区别**:(C) 是 **resolve-time(运行时)** bug,不是录制冻结 → **有 apiParams 的脚本每次跑都中招**;反过来,修 (C) 是运行时改动,**存量脚本不用重录就受益**(前提是它 apiParams 非空——apiParams=[] 的还得先按 (A) 重录才有注入)。所以三者关系:**(A) 冻结→需重录;(C) 时区→需新版、不需重录;(B) 选行→需新版+可能需重录。修法要三管齐下,缺一都可能仍抓不对。**

**🔴 要 Carl 抓什么才能坐实(他有登录态,我没有)——一份就够**:
1. **脚本调试 dump**(webXport popup 该脚本「复制调试信息」,`App.tsx:2153` 起):一次给出 `apiParams:[…]`(空 or 3 参 → 定 b1/b2)、`apiChains` 结构(submit=createDownLoadTask? poll=findPage? 还是断链)、最近 run 的 `mode`(api/click_fallback)。**这一份同时定 (A) 和 (B) 的链形。**
2. DevTools Network 抓两个**响应**:`createDownLoadTask.json` 的**响应体**(看返不返 `taskId`/`data.taskId`)+ `findPage.json`(或 getDownloadUrl)的**响应体**(看每行带不带同一个 taskId、带不带日期范围字段)。定 (B) 能不能靠 taskId 选对行。
3. 决定性实测:在 0.3.48 **重录**一次 one.alimama 导出 → 跑一次"昨天" → 报是否滚 + 复制 run 的 breadcrumbs(in-tab `submit req body:` 行 `api-replay.ts:406-408` 会显示实际发出的 body:startTime 换没换新日期、submit 200 还是掉 click_fallback、取件下的是新行还是旧行)。

**修法(等上面物证定形,均需 Carl 拍发版)**:
- (A):若 (b1) 纯冻结 → **0.3.48 重录即可**让检测+注入生效,无需改码;但先验 csrfId 不沉船。若 csrfId-in-body 会失效 → 代码级:重放前对 alimama 系刷新/剥 body 内 `csrfId`/`loginPointId`(或让 $.ajax 拦截器覆盖之)→ 需 bump + Carl 拍。
- (B):代码级 —— 给万相台加"按日期范围/最新时间戳选行"的取件兜底(类比 JD `pickTaskIdByDate`,但按 findPage 行的日期范围而非 getFileLink);或坐实 createDownLoadTask 响应 taskId 能被提取+匹配 findPage 行即可靠 taskId 路。需 bump + fixture 锁 + Carl 拍。
- **formData 分支修法作废**(前一版结论已撤)。**本次未动任何代码/版本/生产。**

---

## 🤝 worker 交接(2026-07-19,定价修真 worker · 只改文档+文案,未发版)

**干了什么**:按 Buddy 决策(2026-07-19 Carl 拍,`Buddy/decisions/2026-07-19_webxport-pricing-canon-49-lifetime.md`)把定价修真为唯一准本 + 清理全部 ¥30/月 化石。commit `6c95a87`(8 文件,44+/40-),**零逻辑改动**。

- **`docs/scope.md`「付费墙」节 = 定价唯一准本**(节首已标 2026-07-19 修真):¥49.9 一次买断终身(早鸟前 200)= 唯一 offer;无免费版(v0.3.2 起);登录开 7 天全功能试用 → 到期整个 popup 锁 → 买断解锁全部(MCP+云同步);7 天无理由退款;7 天宽限期照旧;对外口径「装上先用 7 天,¥49.9 终身」。scope.md P2 节打了历史设计稿标(实际实现 = Next.js+magic link+sqlite)。
- **对外素材改真**:guide.md 付费节 / marketing.md(Hero V1、定价&包装、TaskMagic 对照、Pillars、早鸟 100→200)/ store-submission.md 中英价格段。
- **历史稿打标不改写**:p2-plan.md(文档头横幅+行内 ⚠️,退款「不退」双重过期行改真)/ decisions.md:56 / v0.2-api-replay.md 商业模式节。
- **src 唯一化石**:`src/background/mcp-bridge.ts` license 报错文案 →「…到 ${URLS.purchase} ¥49.9 终身买断」(引入 URLS 常量,dispatch 逻辑零动)。App.tsx:211 注释本就是现行口径,未动;其余「14 天」命中均为报错统计/路由窗口语义,非定价,未动。
- **验收**:tsc 0 error;测试 **219/219**(= 0.3.48 基线,零回归);grep src/ + docs/ 全目录「¥30/¥288/14 天试用」未标注命中 = **0**(带 ⚠️/🔴/「历史」标的历史行除外)。
- **⏳ 待下版发布**:mcp-bridge.ts 文案改动只在仓库,线上 0.3.48 zip 不含;随下一个正常版本上车(没 bump manifest、没发版、没碰 mcp-server/license/runner/replay 逻辑、生产服务器零碰)。

---

## 🤝 worker 交接(2026-07-16 深夜,同 worker · 0.3.48 已发版)

**0.3.48 已上生产**(Carl 拍板)。构建 = 纯净 worktree @ `714bbb0`(chore bump,含全部 7 笔),worktree 内全量测试 **219/219** 过后 build。上车 commit:`39870a3`(登录过期文案前置追加)`9fdc5b8`(幽灵窗回收)`ab096f8`(adstar 缝链规则+fixture)`3f70488`(poll 预算 180s+模板认 link)`e93d31b`(关弹窗容错+drain 平台化 180s)`1aacef0`(3001 判重放行进 poll)`c3102fe`(form body 日期参数)。

**上线验证(全部 live 核过)**:`extension-version.json` latest=0.3.48 + changelog[0]=0.3.48/2026-07-16(改前备份 `extension-version.json.bak-0347`);`webxport.cn/webxport-0.3.48.zip` 经 301 → webxport.kaerai.club 下载 200,145503 bytes,**sha256 `8593...c3d5` 与本地构建逐字节一致**,zip 内 manifest=0.3.48;`/api/rules` 仍 2026-07-16.1 未被碰。服务器只动了 zip + version json 两样(+pm2 restart 让 Next 认新静态文件,发版脚本标准动作)。**mcp-server 零改动 → 没 publish npm(0.3.5 不变),没动它的版本号。**

**唯一残留**:3001 放行路径(`1aacef0`)真实环境首跑待验——让淘宝星河用户(1191147400@qq.com)更新到 0.3.48 后跑一次现有脚本;栽了拉新诊断包看 breadcrumbs `poll req:` 行。用户更新 = 手动(无商店自动更新):popup 顶部会弹新版横幅(update-check 6h 轮询)→ 一键下载 zip → chrome://extensions 开发者模式下移除旧版、加载解压后的新版;或直接发 `https://webxport.cn/webxport-0.3.48.zip` 让他现在就下。

---

## 🤝 worker 交接(2026-07-16,淘宝星河 adstar 诊断+修复 worker)

**案情**:用户 1191147400@qq.com(0.3.47)淘宝星河 5 连报。根因 = adstar mtop 网关方法名整段点分(`union.adstar.ufc.rpt.taskstart.json`),2026-06-08.1 规则全认不出 → chain 只剩合成 OSS final → 重放拿录制期签名 URL(**TTL 实测 ~10s**,Expires 逐条核算过)必 403 SERVER_FORBIDDEN;click fallback 又栽两坑:① 文件生成 50s~2min17s > drain 20s(记录里文件在 run 判死后 50s 才落地,「no active session」实锤)② 末步等 `button.mux-modal-close` 30s 超时 → step-failed → cancelDrain → 整单陪葬。USER_CANCELED 两条 = 用户手动掐,非代码 bug。

**已发(Carl 明示授权)**:规则热更 **2026-07-16.1** 已上生产 stable(`webxport.cn/api/rules`,`X-Rules-Version: 2026-07-16.1` 服务器侧+外网 IP 直连双验证 200)。改法 = DB `rule_versions` 表 archive 旧 stable + insert 新 stable(一个事务,与 admin createRuleVersion 逻辑同构);**改前备份** `/var/www/webxport-site/data/backups/rule_versions-pre-adstar-20260716-171140.sql`(回滚=拿它恢复或把 2026-06-08.1 行 channel 改回 stable)。服务器只动了 rule_versions 表,别的没碰。⚠️ 服务器 `lib/rules/current.ts` 仍是 2026-05-18.1(惯性漂移,DB 才是准本,lazy-seed 只在 DB 空时用)。**设计取舍:pollUrl 只认 filelink、故意不收 process.list**——已发布扩展的 in-tab poll 模板兜底=「最后一个 poll」,process.list 不带 URL,进 polls 会让重放轮死;只认 filelink 让热更对存量 0.3.47 用户就能生效,不用等发版。

**已 commit 未发版(下版班车,发版 Carl 拍)**:
- `ab096f8` feat(rules): adstar 缝链规则 + fixture(= 服务器发布同一份,单测锁零漂移)
- `3f70488` fix(api-replay): poll 预算 60s→180s(maxAttempts 40→120)+ in-tab 模板选择器/poll-picker 镜像加 `link\b`
- `e93d31b` fix(runner): 尾部关弹窗步骤失败容错(不 cancelDrain 不判死,认定收窄+防误杀单测)+ drain 窗口平台化(adstar 180s,其余 20s)+ click run 整单超时随 drain 加余量
- 测试 **210/210**(基线 192 + 新增 18:regression adstar×3 / poll-picker×1 / replay-tolerance×14),tsc 0 error。**没 bump manifest、没发版、没 publish npm。**

**用户侧下一步(重录实测)**:让用户重启 Chrome(或等 ≤24h 规则自动刷新,popup 无法手动刷)→ **删旧脚本重录一次**(存量脚本的空壳 chain 不会自愈;录的时候从点进推广计划开始,把「导出 → 跳下载中心 → 等文件就绪 → 下载」整段录完,等就绪那段别跳步)→ 跑一次看结果。**残留风险(重录后才能验)**:① taskstart 响应的 taskId 字段能否被白名单/值联动兜底认出;② URL 里 `_tb_token_` 是否录制期冻结(同名 cookie 可现取,若栽了参 csrfId 案 stash@{0});栽了就要用户发新诊断包,看 in-tab debug breadcrumbs 的 `poll req:` 行。全案诊断细节(Expires 逐条计算表/三张脸一个根因/代码坐标)在本 worker 返回件,Buddy 侧有存。

**🔁 二诊+二修(2026-07-16 晚,同 worker)**:用户已重录(多个 5-8 步新脚本),规则 2026-07-16.1 **已到手**、链缝成 **high**、multi-step 真跑通——新死点两处,已修已 commit:
- **3001 判重**:submit 回 `{"success":false,...,"bizErrorDesc":"重复提交任务，请到下载记录中查看！","bizErrorCode":3001}`(4 连报一字不差)。根源 = apiParams:0 → 重放原样重发录制日期 → 服务端判重。旧代码把它当致命错判死,实际任务已存在、文件就在下载记录 → `1aacef0` 放行进 poll(判定收窄:只认 3001/「重复提交」;放行时跳过 taskId 提取,录制 filelink URL 原样轮询;放行后 poll 再失败报错带可区分前缀)。
- **form body 参数全瞎**:adstar taskstart body 是 form-urlencoded,detectParams 只认 JSON → 0 参数 →「固定日期」badge + 3001 结构性必然 → `c3102fe` 支持 form 体检测+字符串级日期替换(编码形态逐字节保持,`_tb_token_`/`ext` 不碰;date-mode fixed→非fixed 断言锁住)。
- click fallback 第 1 步 30s 超时(等弹窗内元素)= **用户从弹窗已开着开始录的**(5-8 步 vs 老脚本 12-18 步)——用户侧问题,重录指引要强调「从进计划页开始录」;但 3001 修复后 API 路已不依赖 click 兜底。
- 二诊物证:error_reports 4 条(`DMFSPRlJfRnCk5iehbSpN` 等,18:00 前后),只读查库,服务器零改动。

---

## 🤝 worker 交接(2026-07-15,发版 0.3.47 worker)

**发了什么**:扩展 0.3.47 已上生产(zip + extension-version.json 均已验证 live,`https://webxport.cn/extension-version.json` latest=0.3.47,zip 经 301 → webxport.kaerai.club 下载 200、内含 0.3.47 manifest)。从纯净 worktree(commit `10993bf`)构建,186/186 测试过。**mcp-server/ 零改动 → 没 npm publish(0.3.5 不变)。**

**0.3.47 内容**(commit `9445d92` + `02e6fbf`):
1. **「No current window」兜底**(arkad.xiaohongshu.com/sycm.taobao.com 近14天16条):定时重放触发时 Chrome 窗口全关 → tabs.create 炸。现命中该错时自动开**最小化**窗口再跑(`src/background/background-tab.ts`)。⚠️ 待 Carl 复核:半夜定时任务会在 Dock 里多一个最小化 Chrome 窗口,选了不抢焦点的保守版。
2. **登录过期说人话**(`src/shared/login-expiry.ts`):失败后 tab 停在登录页 / 错误串有「未登录」信号 → 报错换人话。只提示不代登录。
3. **失败报错捎带更新提示**:失败大户=定时/MCP 用户,从不开 popup 看不到更新横幅 → 失败报错末尾加「你的版本已过时,新版可能已修复」。

**关键结论(生产报错库核证,近14天,error_reports 表)**:
- alimama 26 条报错版本分布 = 0.3.44×10 / 0.3.40×9 / 0.3.23×7,**0.3.45/0.3.46 = 零** → 07-10 的 selector 修复(在 0.3.46,07-10 已发)**有效,余震全是旧版用户没更新**。
- 更新链路本身是通的:extension-version.json 在 webxport.cn 直接 200(无 301),旧版 manifest `<all_urls>` 无权限问题,update-check 自 v0.2 就有(6h 轮询)。**洞 = 通知只挂在 popup,而失败用户是定时/MCP 用户根本不开 popup**(0.3.47 第 3 条就是补这个洞,但只救未来版本;现存旧版用户只能服务器侧触达:dashboard 横幅 / 邮件 / mcp-server 返回里加提醒——留给 Carl 拍)。
- selector 松弛对三个真实用户流的行为已锁进单测(`test/selector-unstable-id.test.ts`,含 `#trigger_mx_7839`);残余风险:`button.asiYyskNaY-custom-gradient` 这类**随机 hash class**(per-deploy 变)不在松弛范围,若也烂了要靠 text/attr 兜底,真实页面未验证。

**在途未提交的取舍**:别的 session 留的 alimama csrfId 清空实验(api-replay.ts,赌页面 ajax 拦截器补新 token,未验证)已 **`git stash`**(stash@{0},带说明)。理由:若拦截器不补,会把「本来还能过的 submit」也打成 403 = 回归风险;而 selector 修复已让 click fallback 兜得住,403 不致命。要恢复:`git stash pop`,先在真 alimama 环境验证再发。

**发版后追加(2026-07-15,code review 过、Carl 拍板)——已 commit 未发版,下版携带**:
- `39870a3` 登录过期人话文案改**前置追加**不替换:原始报错保留在后(诊断库回查 + 站侧分类器认签名都靠原始串)。
- `9fdc5b8` 兜底最小化窗口 run 收尾自动回收:只剩本次 run 的 tab(或空)才关,有用户 tab 一律不动。
- 两笔都只在仓库里(0.3.47 的线上 zip **不含**),测试 192/192 过;发版时机 Carl 拍,凑下个版本一起。

**没做的**:
- 本地 `~/Desktop/webxport-site/` 整个目录 EPERM(sandbox 内外都读不了,Desktop 怪象),extension-version.json 是直接改的**服务器**文件(改前备份 `extension-version.json.bak-0346`)→ 本地 webxport-site repo 的 public/extension-version.json 和 zip **未同步,有漂移**,下个能读该目录的 session 记得把服务器版拉回来对齐。
- main 领先 origin 70+ commits,没 push(仓库无远程推送指令,留给 Carl)。

## 当前状况

线上扩展 **0.3.49**(2026-07-23 发,构建 commit `08c3a07`:C 时区锚定 + B 万相台 findPage 选行),mcp-server 0.3.5。用户更新=手动(popup 横幅 → 下载 zip → 重装),无商店自动更新。规则通道 stable = 2026-07-16.1(adstar 缝链;platformTimeZone 未进远程 rules,扩展默认 Asia/Shanghai)。

## 待办 / 下一步

- [ ] ✅(发版完成,验证残留)淘宝星河用户(1191147400@qq.com)更新 0.3.48 后跑一次现有脚本 = 3001 放行路径真实环境首验;栽了拉新诊断包看 `poll req:` breadcrumb。想要日期滚动 → 重录一次(form body 参数 0.3.48 起可认)。
- [x] ~~下版发版班车 7 笔 commit~~ → **0.3.48 已发(2026-07-16)**,全部上车,见顶部交接节。
- [ ] Carl 复核:「No current window」兜底采用最小化窗口,半夜定时任务会静默开窗,接受否?
- [ ] 旧版用户触达(0.3.23/0.3.40/0.3.44 存量):dashboard 横幅 / 邮件 / mcp-server 侧提醒,方案待 Carl 拍。
- [ ] alimama csrfId 实验(stash@{0}):找真 alimama 环境验证后再定发不发。
- [ ] 本地 webxport-site repo 与服务器 public/(extension-version.json + 0.3.47 zip)对齐(EPERM 解除后)。

## 最近动作

- `10993bf` chore(release): bump 0.3.46 → 0.3.47
- `9445d92` fix(runner): 失败路径三连修(No current window 兜底 / 登录过期说人话 / 失败报错捎带更新提示)
- `02e6fbf` test(selector): 补 trigger_mx_7839 + 生产原样选择器松弛管线行为锁
- `64b55c7` docs: CLAUDE.md 加准本指针 + 发版红线
- `d4caedb` fix(selector): 随机 id 兜底两层修复(alimama 动态 id)—— 0.3.46,已证有效
