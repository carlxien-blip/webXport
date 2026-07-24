# webXport · STATUS

> 本文件 = Carl 确认过的当前状况 + 待办。规则:Buddy 每次干完活、经 Carl sign-off 后回写这里;读项目进度先读这里 + git log。

## 🤝 worker 交接(2026-07-24,0.3.50 发版备料:读表卡片文案 + 全页 fallback 修复 · 已实现+测+build,🔴 暂存待部署,已 bump 0.3.50)

**Carl 要发版 0.3.50(读 DOM 功能 + 新卡片文案)。文案+bump+新 fallback 修复都在 branch `feat/dom-read-table-mvp`,测全绿、build 干净、zip 已打(暂存)。🔴 停在服务器部署之前——等 Carl 重载新 dist 一次成功 live 跑通(真读到 16 行)+ 协调者核 .txt + Carl GO 才真部署。**

- **读表卡片文案(`App.tsx`,先读文风 canon 语料库 `distilled-说人话.md` 后动笔·说人话·全角标点·say-human)**:①类型标签 下载类 `📅 固定日期` → 读表类 `📄 读取页面数据`(读的是当前页面呈现数据、不套日期标签,独立身份 `isReadTableScript`);②上次成功 「读到数据 · 已交 AI 解析」(不说"导出成功/已下载");③上次失败(读表)「没读到数据。多半是标错了地方(标的不是表格),或表格没加载出来。重新录一遍、点「标记表格」把要读的表格标准一点,再跑一次」——**引导用户自救重标,不是"等作者修"**(读表抓空八成标错区域);④step 显示 `📄 读取数据表 …→ 交 AI 解析`(原"→CSV"改)。下载脚本文案不动、不回归(`isReadTableRun` 从 .txt 产物/专属错误串判别,不误伤下载类)。
- **🩹 全页 fallback 修复(Live gate 挡下:pivot 版真跑只抓到表头 0 行商品)**:根因还是 antd 空壳诱饵表——标记 `table.ant-table-fixed`(thead 有、tbody 空),真 16 行在同页**另一个** `.ant-table`;`pickRichestTextContainer` 就近爬只到空壳 wrapper(`ant-table-em`,1 候选=空壳)就停。修:重写成三层——①标记自身有数据→直接读(普通表不回归)②就近爬到富祖先→读它 ③**都稀疏→全页面扫候选容器**(`.ant-table` → `[class*=table]/[class*=content]`),按**通用「数据行富度」**(`tr`/`[class*=row]` 且 ≥2 格 的数量 + `ID:数字` 加权,**不写死 sycm 的 ID:数字**)挑最高的,并列偏向离标记近的。诊断增强 `describeTablePick`(选区从哪来+富度)→ 背景 log → get_recent_logs。
- **🩹🩹 Live 真跑二修(2026-07-24,0.3.50 fallback 版已加载但仍只出表头 → 日志定位两 bug)**:
  - **Bug A(数据只有表头·fallback 阈值假阳性)**:日志 `选区=标记元素自身[ant-table ant-table-em] 数据行富度=1`——空壳表富度=**1**(一个表头样式行,非 0)被旧逻辑当"有数据"短路只读表头(上轮 fixture 空壳富度=0 才兜底触发、没覆盖"低但非零")。修:`pickRichestTextContainer` **antd 页【始终】全页 `.ant-table` 挑数据行富度最高的,绝不因标记富度非零就短路**(= Carl 验证过的 console 思路:空壳 1 vs 真数据 16 → 挑 16)。fixture 改成复现 live:空壳 wrapper 富度=1 + 同页真数据 16 → 断言选 16 那个、不短路;普通表不回归。
  - **Bug B(文案第二处漏网·录制层警告套错)**:脚本详情 `DiagnosisCard` 对"没捕获下载链路"的下载录制警告,读表脚本本无需下载链路、不该显示。修:`DiagnosisCard` 对读表脚本(`isReadTableScript`)短路成读表语汇卡「📄 读取页面数据的脚本 · 直接点「立即运行」…」,不套"重录走到下载"。把 `isReadTableScript`/`isReadTableRun` 抽到 `src/shared/read-table.ts`(可单测,App.tsx 引用)。
  - ~~顺带(低优先):翻页控件识别对 sycm 不准~~ → **已修(见下 🩹翻页三修)**。
- **验收**:`tsc -b --noEmit` **0 error**;`npx vitest run` **275/275**(新增:Bug A 空壳 wrapper 富度=1 仍全页挑到真数据 16 / 普通表不回归 / Bug B `isReadTableScript`·`isReadTableRun` 判别不误伤下载脚本 ×6;结构化+文本路径原有测全留);`npm run build` 干净。**全 fixture(含 antd 空壳诱饵 富度=1 + 真实 innerText),零真实站点/主账号请求。**
- **🔴 manifest 已 bump 0.3.49 → 0.3.50**。mcp-server 未碰不 publish。zip 从隔离 worktree @ 干净 commit 构建(见部署清单)。

- **🩹 翻页三修(2026-07-24,核心已通富度31/真数据/1492chars,但只抓第 1 页;后台共 2 页 20 商品、该表无"每页显示"设置必须翻页)**:病灶=`findNextPageControl` 把 `span.ant-tabs-tab-next`(标签页切换箭头)误当下一页。修:①**精准锚 antd 分页** `.ant-pagination-next`(未禁用,禁用态看祖先 li 的 `.ant-pagination-disabled`/aria-disabled),取其可点 `<a>`/`<button>`;通用兜底只在**分页容器**内找(`.ant-pagination`/`[class*=paginat|pager]`/nav),**显式排除 tabs/面包屑/分页项**;②**翻页判定=行真换了**:antd 每行带 `data-row-key="商品ID"`,`rowKeySignature` 取其集合,点下一页后 `waitForRowKeysChange` 等 row-key 集合变化再抓(无 row-key 退回文本比较);按 row-key 去重防重复页;③**诊断增强** `pageDiag`(每页点了哪个控件+行数+到第几页停)+ `debugNextPageCandidates` 改列分页容器候选+标干扰项 → 背景 log → get_recent_logs。fixture:antd 分页 + tabs 干扰项 → 选分页 next 不选 tabs;禁用态→停;row-key 签名判定。
- **🛡️ 防截断两小改(2026-07-24,翻页三修 live 通过=20 商品两页完整后,Carl 拍板发版前加)**:①**maxPages 20→50**:recorder 录制默认 50;replay 端 `effectiveMaxPages` 设**地板 50**(`Math.max(baked??50,50)`)——Carl 现有 baked=20 的老脚本不重录也享受 50。②**到顶大声警告(防 AI 把半份当全份)**:翻页因**达 maxPages 上限而停且仍有可点下一页**(`!brokeEarly && stillMore`)= 被截断 → `.txt` 引导头紧跟处插 `⚠️ 已达最大抓取页数 N,可能还有更多数据未抓取——本次数据可能不完整。`;**真到底(下一页禁用/没有/行没变)不警告**(Carl 20 商品 2 页正是这种,不误报)。区分靠 `brokeEarly` 标志。
- **验收(防截断后)**:`tsc` 0;`npx vitest run` **287/287**(翻页三修 +7 + 防截断 +5:assembleRegionOutput 截断警告位置/正常不误报 ×2 + effectiveMaxPages 地板 ×3);`npm run build` 干净。

**🔴 服务器部署步骤(待执行,等 Carl live 验 + 协调者 GO,先别跑)**:
1. `scp webxport-0.3.50.zip root@39.105.33.77:/var/www/webxport-site/public/webxport-0.3.50.zip`
2. 备份 `cp extension-version.json extension-version.json.bak-0349`;patch:latest→0.3.50 + downloadUrl + changelog(读 DOM 功能条目)。
3. `pm2 restart webxport-site`。
4. 验:`curl -sIL https://webxport.cn/webxport-0.3.50.zip`→200;`curl -sL … | shasum -a 256`==本地 zip sha;`curl -s …/extension-version.json`显示 0.3.50。
5. `/api/rules` 不动、mcp-server 不动不 publish。
6. `08c3a07…` 系列合 main（发版后）。

**(以下为掉头前的结构化解析实现记录,函数保留作可选模式,留档)** ↓↓↓

---

## 🤝 worker 交接(2026-07-24,🔀 架构掉头:DOM 读取改「抓渲染文本 → 交 AI agent 解析」· 已实现+测+build,🔴 暂存待核验,未 bump)

**Carl 拍板 + 实验已证的架构掉头**:DOM 读取从「插件精解析成 CSV」改成「插件抓标记区域的渲染文本(`innerText`)+ 引导头 → 返给调用的 AI agent(Codex/ClaudeCode/WorkBuddy)自己解析」。**为什么更稳**:`innerText`=可见渲染文本、不依赖 DOM 行结构 → **一举绕开 antd 空壳表/多表骨架那个打了 5 轮的地鼠**(空壳 innerText 空、真数据行 innerText 在)。实验证据:Carl 贴的 sycm 商品排行 innerText,AI 完美读出全部商品+指标(名/ID、值/环比全分好、噪音全滤)→ 解析交用户 agent 即可,插件不硬解析。

- **默认路径改为渲染文本**(`table-extract.ts` 新增纯函数 + `replayer.ts:runReadTable` 重写):`pickRichestTextContainer`(标记区若空壳/稀疏→爬到含数据文本的富容器,启发式=ID:数字 最多的祖先 / 到 `.ant-table` wrapper 停)→ `regionInnerText`(优先 `el.innerText`、退回 textContent)→ `assembleRegionOutput`(引导头 + 各页文本,多页插 `--- 第N页 ---`)。翻页保留(点下一页抓每页文本拼接),换日期仍二期。
- **引导头**(`buildGuideHeader`,Carl 点名的关键环——让 agent「做好心理准备分析」):`【<标题>】表格原始文本(半结构化渲染文本)。请解析为结构化数据:识别表头、逐行商品(商品名+ID)、各指标的数值与环比(如 645.26 / -2.03%,"-"=无对比),忽略"流销词趋/趋势详情关注/运营策略/智能诊断建议/创建测图任务"等操作按钮噪音。`
- **输出 = 存 `.txt`**(`runner.ts:saveReadTableResult`,data:text/plain URL → chrome.downloads 归档),复用现有「返回文件路径」机制 → **无需改 mcp-server**;agent 拿路径读文件、见引导头即进解析模式。
- **CSV 降级**:默认不再产 CSV;`extractTable`/`cleanTable`/`rowsToCsv`/`dedupeAppend`(逐行结构化+名-ID/值-环比拆列)**保留作可选「结构化CSV」模式**(runner 里 `msg.text===undefined` 分支),不接默认、不删——未来 downstream 想要 CSV 可启用。
- **验收**:`tsc -b --noEmit` **0 error**;`npx vitest run` **268/268**(新增:引导头拼接/文本完整保留(真实 fixture)/多页分隔/pickRichestTextContainer 空壳爬升+不误爬 ×6;结构化路径原有测全留);`npm run build` 干净。**全 fixture(含 Carl 真实 innerText 节选),零真实站点/主账号请求。**
- **🔴 待办(不做,留 Carl 拍)**:mcp-server `run_script` 工具**描述**可加一句「read-table 类脚本返回原始表格文本文件,需 agent 自行解析」——但要 bump+publish mcp-server,本轮没动 mcp-server。
- **产物预览**:`.txt` = 引导头(见上)+ `\n\n` + 区域 innerText(名/ID/值/环比/按钮噪音全原样,交 agent 分辨)。多页则 `--- 第1页 ---`/`--- 第2页 ---` 分隔。

**(以下为掉头前的结构化解析实现记录,函数保留作可选模式,留档)** ↓↓↓

---

## 🤝 worker 交接(2026-07-23,DOM 读取表格 MVP · stage-1 已实现+测+build,🔴 暂存待核验,未 bump/未发版)

**Carl 拍板建 DOM 读取最小 MVP(读当前渲染表→CSV,风控优先、绕开 sign)。已在 branch `feat/dom-read-table-mvp` 实现完、测全绿、build 干净、未 bump。🔴 分段协议:停在此,等协调者核验 diff+测试后再谈发版(Carl 拍)。** MVP **含经典页码翻页**(截图确认商品排行=经典页码非虚拟滚,顺手做了)。

- **核心(纯函数,jsdom 单测)** `src/shared/table-extract.ts`:`extractTable`(原生 `<table>` + ARIA grid,锚语义/ARIA 结构非哈希 class)、`rowsToCsv`(RFC4180 转义 + UTF-8 BOM + 无表头补「列N」)、`dedupeAppend`(翻页整行去重)、`findNextPageControl`(文本「下一页」+ disabled/aria-disabled 识别)、`cellText`(折叠空白、**截断 `…` 原样保留**)。
- **类型** `types.ts`:Step 联合加 `ReadTableStep`(表容器 selector + maxPages + label)。**消息** `messages.ts`:`replay/table-data`(headers/rows 回传)。
- **重放** `replayer.ts:runReadTable`:`findElement`(复用现成 selector 引擎 + unstable-id/data-spm 对策)定位表 → `extractTable` → 经典页码翻页循环(`findNextPageControl` + `clickElement` + `waitForMutationQuiet` + `dedupeAppend`,停:无下一页/禁用/到 maxPages/无新行)→ send 回 background。全程**只读已渲染 DOM,零额外网络请求**。
- **存盘** `runner.ts:saveTableCsv`:`rowsToCsv` → `data:text/csv` URL → chrome.downloads(downloads.ts 归档进 `webxport/<folder>/`)。
- **录制侧** `recorder.ts`:录制浮窗加「📊 标记表格」按钮 → 一次性 markMode:下一次页面点击捕获所属表容器(`findEnclosingTable`:优先 table/role=grid,否则往上找含 ≥2 行的祖先)为 read-table 步骤,吞掉该次点击(不触发排序/跳转)。`App.tsx` 步骤列表加 read-table 显示(📊 图标 + 「读取数据表 …→CSV」)。
- **🔧 端到端修复(2026-07-24,Carl dev build 真页测出 → 已修)**:接线是通的(mode=click 走到 runReadTable),但 `extractTable` 从 sycm 商品排行读出 **0 行**,根因两个都占:① sycm 是 **div-grid**(`<div class="...row..."><div class="cell">`),非 `<table>`/`role=row` → 旧的行识别一个不匹配;② **读太早**(重 React 页 1 秒就读、表没渲染)。修:**放宽行/格识别**(`table-extract.ts`:`collectRows` 加 div-grid 兜底 = 最外层 `[class*="row" i]` 且 ≥2 格,排除 arrow/嵌套误命中;`rowCells` 退回 `[class*="cell"|"col" i]`→直接子元素;`isHeaderRow` 加 class 表头词元判定;锚语义/ARIA 优先、div 兜底的顺序);**wait-for-render**(`replayer.ts:waitForRenderedRows` 轮询容器直到 ≥1 行或 10s,翻页后同样等 5s);**0 行诊断**(`summarizeContainer` 把容器 tagName+class+子结构概要 embed 进错误 → `runner.ts` 背景 console.warn step-failed → `get_recent_logs` 可捞,下次失败不用手抓 DOM)。补 div-grid fixture 测(含「class 含 row 但非真行不误判」)。
- **🎉 端到端跑通(2026-07-24,协调者 MCP run_script,零风控)**:sycm 商品排行读到 **16 行真商品**,div-grid 修复生效、CSV 落地。
- **✨ 数据质量打磨(2026-07-24,拿真实 CSV 当证据修毛边)**:清洗逻辑进 `table-extract.ts:cleanTable`(纯函数、**检测到形态才拆、不打坏通用性**):① 名+ID+UI噪音粘一格 → 拆「商品名/商品ID」(仅当列多数含 `ID:数字`,丢 ID 后的「较昨日同时段/流销词」等尾巴);② 数值+环比粘一格 → 拆「值/环比」(仅当列多数匹配 `<数值><±pct>%`);③ 整列全空 → 丢;④ 非数据行(不含 `ID:数字`,如尾部「趋势详情/智能诊断建议」按钮块)→ 丢。**翻页放宽** `findNextPageControl`(sycm 首轮没翻成):认 class 含 next 的图标/aria-label=下一页/符号 ›»→,排除上一页+禁用。**诊断**:成功也回传第一数据行 `outerHTML`(截断)+「下一页」候选 → `runner.ts` 背景 console.log → `get_recent_logs` 可捞,让协调者验证清洗对不对/翻页为何没触发。
- **🔬 值-环比正则修真(2026-07-24,协调者拿真实捕获串独立验出两漏)**:`VALUE_RATIO_RE` 原只认「纯数字值 + `±pct%`」,漏 ① **值本身是百分比**(转化率列 `2.12%-33.12%` → 值 `2.12%` + 环比 `-33.12%`)② **环比是「-」**(无对比:`2.91%-`/`143.47-` → 环比空)。修:`/^([\d,]+(?:\.\d+)?%?)\s*([+-]\d+(?:\.\d+)?%|-)$/`(值组加可选 %、环比组【必需】= `±pct%` 或单个 `-`,`-`→空)。**环比必需 = 保「检测到形态才拆」网关**:纯数字列(`518.46`/日期 `2026-07-20`)NO MATCH → 不被误拆出空环比列(通用性不回归)。node 独立核过全部真串 + 两个原过例不回归。
- **🧩 antd 固定列表格爬升修复(2026-07-24,Live 复测暴露、诊断精准定位)**:sycm 商品排行是 antd `<Table>`,为固定列/固定表头渲染**多个 `<table>`**;标记可能命中**空壳** `table.ant-table-fixed`(colgroup+thead、tbody 空),真数据在兄弟 `.ant-table-body` 下那个 → collectRows 读 0 行放弃(诊断实锤:`标记容器=table.ant-table-fixed 直接子×3=[colgroup, thead, tbody]`)。修:**① 提取侧爬升(主修)** `extractTable` 直接容器读 0 行时,爬到最近 `.ant-table` wrapper(非 antd 则 ≤3 层找含多表容器),在其内**挑「数据行最多+列最全」的子表**读(`tableScore`=行数×1000+列宽,让固定列窄表让位给全列表);所选表无表头 → `standaloneHeaders(wrapper)` 补(antd body 表 thead 可能 hidden)。**② 录制侧** `findEnclosingTable` 点中 antd 表内部优先解析到 `.ant-table` wrapper(非 antd 维持原逻辑)。**③ 诊断增强** `describeTableSearch`:0 行时报「爬升到哪个 wrapper、几个候选表各多少行、最大多少行」。**列可能被固定列拆表的风险**(商品名在一表、指标在另一表):第一次成功读到全列说明大概率单表全列;真拆表则挑行最多列最全的,拆表合并留二期(见「已知局限」)。
- **验收**:`tsc -b --noEmit` **0 error**;`npx vitest run` **262/262**(231 基线 + 新增 31:extractTable 原生/ARIA/**div-grid**/**antd 空壳爬升×3**、表头映射、截断保留、翻页去重、**下一页放宽×3**、**cleanTable 名-ID/值-环比(含百分比值/「-」环比/不回归/纯数字不误拆)/空列/非数据行/通用性×9**、CSV 转义);`npm run build` 干净(76 modules)。**stage-1+打磨 全 fixture DOM 单测(sycm 真实毛边+真实串+antd 结构用贴近/真 fixture 复现锁定),零真实站点/主账号请求。**
- **依赖**:加 **`jsdom` 仅 devDependency**(fixture DOM 测试用,**不进扩展 bundle**,vite 只打 src/)。package.json/package-lock 有改动。
- 🔴 **已知局限(MVP,记档)**:① 截断单元格 `…` 如实 dump 原文、不去 tooltip 捞完整值(数值清洗二期);② 换日期不做(读当前页当前日,二期);③ CSV 用 data: URL(小表足够,超大表二期改 Blob);④ 翻页/换日的端到端真页行为 stage-1 未验(fixture 只验纯逻辑)。
- **未 bump manifest(仍 0.3.49)、未发版、未碰生产/rules/mcp-server、未撩主账号。** 等协调者核验 + Carl 拍发版才 bump(→0.3.50)+ 隔离 worktree 构建 zip。

**stage-2 端到端(需 Carl 在场,DOM 读=零额外请求=风控安全)**:① 载 dev build(`npm run build` 出的 `dist/` → chrome://extensions 开发者模式加载)②在生意参谋商品排行页录一次:点「📊 标记表格」→点商品排行表任意处→完成 ③跑一次 → 看 `Downloads/webxport/<folder>/…csv` 是否 = 两页商品行、表头对、翻页去重对、截断值如实。

---

## 🤝 worker 交接(2026-07-23,「抓纯数据接口(无下载)」新能力 scoping · 只评估,零代码/零发版)

**结论先行:可行,无死结。工作量 = MVP ~M(2–4 天),全量(含分页+CSV)~L(1–1.5 周)。两个大头风险:① sycm 这类接口要不要 per-request 重签 ② 分页 JSON 形态通用性。强烈建议先做 30 分钟 spike 打掉 sign 风险再估死。**

**样本**:sycm.taobao.com/cc/item_rank 商品排行页**无导出按钮**,数据来自 `GET sycm.taobao.com/cc/item/view/top.json?dateRange=2026-07-16|2026-07-22&dateType=recent7&pageSize=10&page=1&order...`。Carl 录一次 = `interesting=12, downloads=0 → no chains`。

**核心死结点已定位**:链检测 100% 靠 download 事件锚——`api-capture.ts:122-126` `stopCapture` 只 `for (const d of dedupedDownloads) detectChain(d, …)`;下载=0 → 一条链都不建。但 `detectChain` 本身**已能产出单步链**(submit=undefined/polls=[]/final=该请求 → confidence 'medium',见 `:454-457`),缺的只是「不靠 download、让用户指定某个已捕获 JSON XHR 当 final」的入口。

**六点逐条结论(code-grounded)**:
1. **选靶(录制侧)**:改 `stopCapture`(`api-capture.ts:66-142`,已返回全部 `requests`)+ 新增 `buildDataChain(req)` 造单步 ApiChain;`endRecording`(`index.ts:300-315`)在 downloads=0 时走这条。UI 加"选目标接口"picker——**响应体已有**:MAIN-world fetch-interceptor(`src/content/fetch-interceptor.ts`)对 **GET+XHR 都截响应体** → `attachResponseBody` → `responseBodyText`,所以能预览 JSON + 形态启发式(GET + CT=json + body 是对象数组 → 候选,按数组长度/大小排序,从 12 个噪音 json 里浮出真数据接口)。**MVP 建议:用户显式点选(带响应预览),不做自动判定**(diagnosis/strategy/verify.json 噪音多,启发式易错)。
2. **重放**:单步 replay 路已存在(`api-replay.ts:245-280`),但当前只有 xhs「headers 签名」走 in-tab fetch 拿 body;其余分支只把 URL 丢给 chrome.downloads(**不带 csrf/sign 头、不回 body**)→ 对 sycm 直接用会拿到登录页/错误 JSON。**要新增**:一条「in-tab / MAIN-world 签名 GET → 取 JSON body → base64」路径(复用多步里 alimama/taobao 的 `isAlibabaHost` + jQuery `$.ajax` MAIN-world 签名机制,`api-replay.ts:409-445`)。`needsMainWorld` 闸(`:80-85`)现按 `chain.submit.url` host 判,单步要改按 `chain.final.url` host 判。**中等**,风险由 sign 决定。
3. **分页**:**净新增,现架构无「循环同一请求翻页聚合」**。要:识别 page 参数 + 定位 JSON 里的行数组 + 判空页停。endpoint 形态相关,中–大。**MVP 可先不做**(pageSize 设大、page=1 抓一页)。
4. **sign/鉴权(大头)**:sycm 属 alimama 家(taobao.com host,已在 MAIN_WORLD_HOSTS/isAlibabaHost)。若只靠 cookie → in-tab fetch 直接成(S);若 per-request 时间戳/mtop 签名过期 → 要 MAIN-world 页面上下文重签(sycm 的签名器 ≠ xhs 的 _webmsxyw,可能要新适配)。**未知,决定 replay 是 S 还是 L**。→ spike 先打。
5. **输出**:base64 → `data:` URI → chrome.downloads **已通**(`runner.ts:516-520`),存原始 `.json` = **S**。转 CSV/xlsx(解析行数组→拉平→列)endpoint 形态相关、嵌套/i18n 列麻烦 = 另算 M。**MVP 存原始 JSON,CSV 后置**。
6. **日期滚动复用(基本白捡)**:`collectUrlHits`(`api-params.ts:269-316`)扫 URL query,且**单步无 submit 时会扫 final URL**(`:279` 的 `if (target==='final' && chain.submit) continue` 对单步不触发)→ 这个 GET 的 `dateRange=A|B` 被 `findDateSubstrings` 抠出**两个** YYYY-MM-DD → begin/end 对 → 0.3.49 的 TZ-aware URL-patch 注入直接**每天滚动**。**唯一坑**:`dateType=recent7` 是相对窗口 token,和 dateRange 语义耦合——改 dateRange 若不同步把 dateType 翻成 day/custom,服务器可能忽略注入日期(同 sycm 自动更新/granularity 陷阱那一类)。需真页面验一次,必要时加个小「dateType 联动」规则(类比 `isSingleDayRange` granularity fixup `:693-706`)。

**工作量粗分解**:选靶(capture+picker UI,最大单块)~M 1–1.5d;重放(签名 GET→body)~M 1d(sign 风险驱动);存 JSON ~S 0.5d;日期滚动 ~S 0.5d(多靠白捡+真页验证);分页 ~M–L 1–2d(MVP 砍);CSV ~M 1d(MVP 砍)。→ **MVP(选靶+签名GET+存JSON+日期滚动,不含分页/CSV)= M,2–4 天。**

**风险/未知**:① sign 是否 per-request(决定 replay 量级,最大未知)② 分页行数组路径/判空的通用性 ③ 选靶启发式误判(MVP 用人工点选规避)④ dateType↔dateRange 语义耦合(真页验)⑤ 无 download 事件 → 但 data: URI 仍产生一次 download,`waitForDownloadValidation` 照常能校验(expected ext=json)。

**推荐**:**值得做**——解锁一整类「只展示、无导出按钮」的后台表(sycm/生意参谋大量此形态),且日期滚动几乎白捡,杠杆高。**先跑 spike(30 分钟,不写正式代码):在 Carl 已登录的 tab 里对那条 top.json 做一次 in-tab fetch(credentials:include + 回放捕获 headers)看回真数据还是登录页——这一测直接定 sign 风险、把 M/L 估死。** MVP 只做「人工点选目标接口 + 签名 GET 存原始 JSON + 现成日期滚动」,分页/CSV/自动判靶全部二期。

**🧭 DOM 读取路线评估(2026-07-23,vs API 重放)——结论先行:可行,MVP ~M(读当前渲染表→CSV,不含翻页/换日 = S–M 2–3 天);风控上明显优于 API 裸重放(今天裸重放已触发主账号风控警告),且完全绕开 sign 问题。但翻页完整度 + 日期灵活度弱于 API。推荐:两条互补——「无导出按钮页 + 风控敏感账号」先上 DOM MVP(读屏就走、零额外请求),API 路线留作「要任意历史/全量翻页」时用(待 sign spike)。**

- **接哪条路**:扩 **click/step replay**(`replayer.ts`)+ selector 引擎(`selector.ts`)。**已有强精准前例**:`runner.ts:605 clickReadyDownloadForDate` = MAIN-world 注入、`querySelectorAll('tr,[class*="row"],li')` 迭代行、读 `textContent`、按启发式匹配、派完整 pointer 事件序列——**表读取 = 同形状去掉"点"、加"收集行×格"**。复用:`findElement`(定位表容器)、`extractText`、`isUnstableId`/`relaxUnstableCssIds`/`data-spm-*` 剔除(`selector.ts:12/23/42`)≈ 定位问题解决 60–70%。新增:行/格结构迭代 + 表头列名映射 + **新 Step 种类**(`types.ts:9` Step 联合加 `ReadTableStep`;`replayer.ts:64` runStep switch 加 case)+ 录制侧"标记这张表"UI(`recorder.ts`)。**注入能力现成**:content script(`src/content/index.ts`)ISOLATED 世界可读渲染 DOM;`world:'MAIN'` executeScript 已在 5 处用(读页面 JS 全局/React state 用),两种来源都在手。
- **翻页/虚拟滚动(最大痛点,比 API 翻页更难)**:每页 ~10 行。**经典页码翻页**(点「下一页」)→ 复用 `clickElement` + `waitForMutationQuiet`(`replayer.ts:88/168`)循环 + 按行 key 去重累积 = S–M。**虚拟滚动**(只渲染可见行、滚动回收)→ 难得多:须增量滚动、读 delta、去重、判尾,行会 unmount → 边滚边收 = L。sycm 商品排行大概率经典页码(易档)。**未知:页码 vs 虚拟滚,决定 S 还是 L**——不撩主账号,靠 Carl 截图/描述定。
- **选择器脆性 / 更稳来源**:阿里随机 class + `data-spm-*` 现有对策已罩单元素查找;**表读取应锚语义/ARIA 结构**(`<table>/<tbody>/<tr>`、`role=grid/row/columnheader/gridcell`、aria-*)而非录制的 class 路径——远比哈希 class 稳,前例 `clickReadyDownloadForDate` 就用通用结构选择器。**最稳来源 = 页面 JS state**(React fiber props / Redux store / `window.__INITIAL_STATE__`)经 MAIN-world 读,拿到干净类型化数值、免 DOM 解析、免 CSS 抖动;**但定位对的 state 对象 = 逐站逆向、随其 deploy 脆、不通用 → 列为二期优化,非 MVP**。MVP = ARIA/table 结构读取(够稳、通用)。
- **数据格式解析**:单元格是展示串(`1,083.00`/`+96.20%`/图标/迷你图 SVG/**截断 `…`**)。清洗:去千分位、`%`→数值或留串;表头从 `<th>`/`role=columnheader` 取(通常干净)。难度 S–M。**MVP 可直接 dump 单元格原文**(所见即所得),数值归一化二期。🔴 **截断单元格 = DOM 独有的丢值风险**(完整值只在 tooltip,DOM 可能只有 `…`)——API 路无此问题。
- **换日期**:DOM 只有当前日;换日 = 驱动日历 picker(点开→选日→等重渲染→重读)= click/step replay 本行,但**比 API 难**:API 换 URL query(0.3.49 TZ-aware 注入几乎白捡),DOM 要驱动日历控件到目标日 = 脆 UI 自动化。**可复用 0.3.49 的"目标民用日期计算"(该滚到哪天),但"怎么在 UI 里设进去"全新且脆**。M–L。捷径:若该页 URL/hash 带 dateRange 参数、改参数即重渲染,则 ≈ S——**未知,不撩主账号,待验**。
- **输出**:行×格 → **CSV 比 API 的 JSON→表更顺**(DOM 本就表格:表头=列、体行=记录)。CSV=S;xlsx=S–M。DOM 路线真优势。存盘复用现成 base64→`data:`URI→chrome.downloads(`runner.ts:516`)。
- **风控友好度(DOM 完胜)**:读已渲染内容 = **零额外网络请求**(数据已在页上);唯一网络 = 拟人驱动翻页/换日的 UI 交互,与用户真手点无异。剩余暴露点:① 自动化节奏——`replayer.ts:9-14` 已随机 300–1500ms 间隔 + 完整 pointer 事件(`clickReadyDownloadForDate` 派 pointerover/down/up 序列);② webXport 注入痕迹(MutationObserver + 合成事件,原理可测但**不走网络**);③ 翻页点太快像 bot(用现成随机间隔 + mutation-quiet 缓)。**对比:API 裸重放 = 在正常页面流之外重发签名请求 = 今天触发警告那个动作;DOM 路暴露面 ≈ 一个手快的真人。**

**DOM vs API 对比(1–5,5 最好)**:

| 维度 | API 重放 | DOM 读取 |
|---|---|---|
| 风控风险(越高越安全) | 2(裸重放已触发主账号警告) | **4**(读已渲染,仅拟人 UI 驱动) |
| MVP 工作量(越高越省) | **4**(M 2–4 天) | 3(读当前表→CSV S–M 2–3 天;+翻页 M 3–5) |
| 稳定性/抗改版 | **4**(接口比 UI 稳;但 sign 会变) | 3(DOM/CSS 随改版;ARIA 较稳 + unstable-id 对策) |
| 数据完整度(翻页) | **4**(page 参数循环干净) | 2–3(虚拟滚动难 + 截断丢值) |
| 日期灵活度 | **5**(URL query + 0.3.49 白捡) | 2–3(驱动日历 UI,脆) |
| 输出 CSV | 3(JSON→表) | **4**(DOM 本就表格) |
| sign/鉴权依赖 | 依赖(可能贵,spike 未完) | **0/免疫**(不发接口请求,无 sign 问题) |

**工作量估(DOM)**:标记表+日历+翻页控件(录制 UI,最大块)~M 1.5–2d;表抽取(定位+行格迭代+表头,ARIA 锚,前例降本)~M 1–1.5d;翻页(经典页码 S–M ~1d / 虚拟滚 L 2–3d);换日(驱动 picker + 复用 0.3.49 目标日计算)M–L 1.5–2d(URL 参数可行则 S);解析清洗+CSV ~S–M 1d。→ **DOM MVP(标记表+读当前页+经典翻页+CSV,不含换日)= M,3–5 天;最小安全版(只读当前渲染表→CSV,无翻页无换日)= S–M,2–3 天;全量(换日+虚拟滚+数值清洗)= L,1.5–2 周。**

**推荐**:**风控是当下真痛点(主收入账号已被警告)→ 这张页 + 敏感账号先走 DOM。** 最小安全 MVP = **标记表 → 读当前渲染行×格 → CSV**(零额外请求、绕开整个 sign 问题/spike)。API 路线留给「要任意历史日期 + 全量多页」时用,那时日期滚动几乎白捡但需先解 sign。两条互补,不是二选一。**DOM MVP 直接让 sign spike 对这条页变 moot。**

**风险/未知(DOM)**:① 页码 vs 虚拟滚动(定翻页 S/L,不撩主账号→Carl 截图定)② 截断单元格丢值(DOM 独有)③ 日历自动化脆 / URL 参数换日是否可行 ④ 选择器随其 React deploy 漂(ARIA + unstable-id 对策缓)⑤ 读 JS state 更干净但逐站逆向、不通用(列二期)。

---

**🔬 sign spike 状态(2026-07-23)**:Carl 拍板跑。**CDP 路走不通**:Carl 勾了「Allow remote debugging for this browser instance」(chrome://inspect 显示 Server running at 127.0.0.1:9222),但该**toggle 模式**下 Chrome 的 `/json/version` 返 **HTTP 503**、不提供经典 HTTP CDP 发现端点 → web-access proxy 连不上(proxy 需要 Chrome 用 `--remote-debugging-port=9222` **启动参数**拉起,toggle 不等价,需整个重启 Chrome)。**改走更快更稳的路 = Carl 自己在 sycm 商品排行页 F12 Console 粘一段只读探测代码**(replay 页面自己发过的真实 top.json 请求、只换成过去单日、credentials:include),把打印结果回贴。判定逻辑:URL 里"鉴权味"参数只有 `token=_tb_token_`(cookie 派生 CSRF)+ `_=<ts>`(cache-buster)且 replay 回真数据 = **便宜**;若带 `_m_h5_tk`/mtop `sign`/H5 签名或 replay 报 token/sign 错 = **中/贵**。探测片段 + 读法已交协调者转 Carl。**结论待回贴。**

---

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
