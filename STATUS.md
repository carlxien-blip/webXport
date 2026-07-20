# webXport · STATUS

> 本文件 = Carl 确认过的当前状况 + 待办。规则:Buddy 每次干完活、经 Carl sign-off 后回写这里;读项目进度先读这里 + git log。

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

线上扩展 **0.3.48**(2026-07-16 发,构建 commit `714bbb0`),mcp-server 0.3.5。用户更新=手动(popup 横幅 → 下载 zip → 重装),无商店自动更新。规则通道 stable = 2026-07-16.1(adstar 缝链)。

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
