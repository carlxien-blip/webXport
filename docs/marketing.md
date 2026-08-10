# webXport Marketing Doc

> 工作文档,基于 2026-05-18 真实调研(TaskMagic 营销逆向 + 中文用户痛点 + 海外 MCP 用户痛点)。
> 每条主张都有证据锚。没证据的列在 §10 待验证。

---

## 1. 一句话定位(3 个候选,等用户拍)

**核心定位**:webXport 专攻**没有可用 MCP / 没开放 API 的后台**——淘宝商家中心、抖店罗盘、小红书蒲公英、视频号助手、各种垂直 SaaS、公司内部老系统。**不和飞书 / Notion / Linear / Stripe 抢——它们都有体面的 MCP**。

| | 文案 | 优点 | 风险 |
|---|---|---|---|
| A | **「让 AI 调用你登录态的后台——不挑平台、不要 API」** | 一句话讲清差异化,反 Browser Use 反 Zapier | "登录态"对非开发者陌生 |
| B | **「录一次淘宝/抖店/小红书后台,AI 永远会拉数据」** | 具体平台名 = SEO 钩子 + 画像 A/B 立刻有共鸣 | 海外用户看不懂 |
| C | **「The MCP server for SaaS dashboards that don't have one.」** | 海外开发者一秒懂 | 中文翻不出来 |

推荐组合:**中文 B 当 hero(SEO+情感共鸣),A 当 sub-hero(讲清边界);英文用 C**。

---

## 2. Positioning Paragraph

> webXport 不是 RPA,不是爬虫,不是 Browser Use,不是 Zapier。
> 它只做一件事:**让 AI agent(Claude / Cursor / Cherry Studio)调用那些没 MCP、没开放 API、但你已经登录过的后台**——淘宝、抖店、小红书蒲公英、各种垂直 SaaS、公司内部系统。
> 你在自己的 Chrome 上录一次,后续 AI 通过 MCP 调用是**确定性 fetch**:0 LLM 推理、毫秒响应、用你日常 IP + 真 Chrome 指纹,**反爬不在它的识别范围里**(详见 §10)。

对标位置(为什么不和它们正面打):

| | 是什么 | webXport 不和它竞争的原因 |
|---|---|---|
| Zapier / Make | 接已开放 API 的应用 | 你的后台**根本没 API**,Zapier 接不进来 |
| 飞书 / Notion / Linear / Stripe MCP 官方版 | 这些平台官方有 MCP | 官方做得比你好——**不要抢** |
| 影刀 / 八爪鱼 / TaskMagic | 浏览器自动化执行 | AI agent 调用不进来,且不复用你日常 Chrome |
| Browser Use / Computer Use / Stagehand | AI 实时驾驶浏览器 | 烧 token、慢、经常错点 |
| **webXport** | **没 API / 没 MCP 的后台 + AI 通过 MCP 调用 + 用户真 Chrome** | —— |

---

## 3. 三个核心目标客户画像

### 画像 A:**多店铺电商运营 / 财务对账员**(中国)

- **真实痛点引用**(帆软白皮书反复转引的案例):
  > 「财务人员每天需花费数小时**登录 10 余个店铺后台采集账单**;数据格式不一,人工整理极易出错」
  > —— [实在智能 · 电商数据怎么导出](https://www.ai-indeed.com/encyclopedia/18430.html)
- **现有方案**:影刀 RPA / 八爪鱼 / 单点 Chrome 插件(如蒲公英导出器)/ 手动 Excel
- **为什么不满意**:
  > 「运行时电脑会被占用,基本不能动电脑」「AI 充值起点 100 元起步」「语法是多种编程语言的畸形种」
  > —— [知乎 · 用了半年影刀](https://zhuanlan.zhihu.com/p/1977333712774508859)
- **webXport 凭什么赢**:扩展跑在他自己 Chrome 里、不占工位机器、店铺加新店只要再录一次、且能让 AI 起报表

### 画像 B:**多平台自媒体 / MCN 数据岗**(中国)

- **真实痛点引用**:
  > 「每天光是登录不同平台就要浪费大量时间...各后台数据格式不一,要汇总分析就得**手动录入表格**」
  > —— [闪控猫 · 自媒体多平台管理痛点](https://shankongmao.com/content/news/27389)
- Chrome 商店已有 [小红书蒲公英数据导出](https://chromewebstore.google.com/detail/%E5%B0%8F%E7%BA%A2%E4%B9%A6%E8%92%B2%E5%85%AC%E8%8B%B1%E6%95%B0%E6%8D%AE%E5%AF%BC%E5%87%BA/bhiafckehgmadfgeijbkbfoojobpagfp) 这种单点工具,**证明痛点真实存在 + 用户愿意装插件解决**,但没人提供「通用 + AI 可调」方案
- **webXport 凭什么赢**:不止蒲公英——抖店罗盘、视频号助手、B 站创作中心、小红书千帆,**用户自己录什么就有什么**,且能交给 AI 跑日报

### 画像 C:**Claude Code / Cursor 重度用户**(中国 LINUX DO / 海外 r/ClaudeAI)

- **真实痛点引用**:
  > 「半个月烧了一千万 tokens」「当多个 MCP 服务器启用时,即使发一句简单的 hi,也会消耗 20k+ tokens」
  > —— [LINUX DO](https://linux.do/t/topic/511526) / [V2EX t/1135637](https://www.v2ex.com/t/1135637)
  
  > "AI agents are great at writing code but **stop and ask you to take over the moment they need to check a dashboard**, test a UI, or do anything in a browser."
  > —— [Hanzi · I gave my AI agent access to my real browser](https://dev.to/hanzi_li_a5de8de508242d14/i-gave-my-ai-agent-access-to-my-real-browser-heres-what-happened-3fh7)
  
  > "**95% of MCP servers are utter garbage**" + 52% 的 1847 个公开 MCP server **已死(90+ 天无 commit)**
  > —— r/mcp 流传句 + [RapidClaw audit](https://rapidclaw.dev/blog/mcp-servers-dead-what-it-means-2026)
  
- **现有方案**:browser-use / Playwright MCP / Computer Use / Cline + Stagehand
- **为什么不满意**:
  > 「Computer Use 找个航班价格要 12 次 LLM 调用、$5」—— [HN 41944637](https://news.ycombinator.com/item?id=41944637)
  > 「Stagehand operator is slow——Home Depot 搜个产品 5 分钟」—— [stagehand#709](https://github.com/browserbase/stagehand/issues/709)
  > 「MCP OAuth has stopped working a few days ago」—— [Atlassian community](https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/MCP-OAuth-has-stopped-working-a-few-days-ago/td-p/3145161)
- **webXport 凭什么赢**:
  - 录制后是**确定性 fetch**,0 LLM token、毫秒响应、不烧钱
  - 复用 Chrome session,**不用走任何 OAuth**——平台的 OAuth 接错了关 webXport 啥事
  - 单用户工具,**不需要做企业级多租户**(规避「99% MCP servers are single-user only」这个普遍痛点——webXport 就是 by-design 单用户)

---

## 4. 核心价值主张(5 条,按 hero ladder 排)

| # | 主张 | 证据锚 |
|---|---|---|
| 1 | **专攻没 MCP / 没 API 的后台** | 52% 的公开 MCP server 已死([RapidClaw audit](https://rapidclaw.dev/blog/mcp-servers-dead-what-it-means-2026));真正缺的是中长尾 SaaS / 国内电商后台,没人做 |
| 2 | **用你的真 Chrome,反爬不在话下** | TaskMagic 自带 Chromium →「automations won't remember sessions」;webXport 复用你日常 session + 真指纹 + 真 IP,**不在反爬识别范围内**(详见 §10) |
| 3 | **录一次,AI 永远会** | Sangkwun/sandy「deterministic replay without LLM inference」证明这个 thesis 有人在抢 |
| 4 | **0 LLM 推理,不按 token 烧钱** | LINUX DO「半个月烧一千万 tokens」+ HN「Computer Use $5 for one flight search」 |
| 5 | **不要 OAuth,不上传数据** | Atlassian / OpenCode OAuth 真实 bug 报告 + Arsturn「OAuth in MCP is a hot mess」+ 本地运行规避数据出境 |

---

## 5. Hero Copy(中英 3 版各列,等用户挑)

### 中文

**V1 — 具体平台名(SEO + 共鸣,推荐)**
> # 录一次淘宝/抖店/小红书后台,AI 永远会拉数据
> 这些平台没 API、没 MCP,只有 webXport 能让 Claude / Cursor 直接调用。
> 用你日常 Chrome 跑,**不触发反爬**。装上先用 7 天,{月付价} 或 {买断价}(价格现从 scope.md 取)。

**V2 — 痛点情绪**
> # 早上喝咖啡的时候,AI 已经把昨天 10 个店铺的账单拉好发到飞书了
> 不是让 AI 在浏览器里乱点——是你录一次,AI 永远会跑。0 推理调用,不烧 token。

**V3 — 对标叙事**
> # Browser Use 烧 token,影刀不接 AI,Zapier 没你后台的接口
> webXport:专做没 MCP 的后台,用你自己 Chrome 的登录态,录一次,AI 通过 MCP 调用。

### English

**V1 — The wedge(推荐)**
> # The MCP server for SaaS dashboards that don't have one.
> Record once in your already-logged-in Chrome. Claude / Cursor / Cherry Studio
> call it via MCP. Zero LLM inference. Zero anti-bot risk — it's literally your browser.

**V2 — Against the alternative**
> # Stop paying $5 every time Claude opens a browser.
> webXport records your dashboard actions once. After that, it's a deterministic
> MCP tool. No tokens. No OAuth. No "MCP server stopped working again."

**V3 — Indie hacker tone**
> # Stop waiting for [your SaaS] to ship an MCP server.
> 52% of public MCP servers are already dead. The rest only work for one user.
> Record your own — in the Chrome you're already logged into.

---

## 6. Magic Moment 故事(对标 TaskMagic「陪孩子」)

TaskMagic 用户最常被引用的一句:

> "It has given me the ultimate gift: **more time to spend with my kids, away from the laptop screen.**"
> —— FullstackAIDUsman, AppSumo 5⭐

**webXport 的等价钩子(候选)**:

| 受众 | 钩子 |
|---|---|
| 电商财务 | 「以前每月对账三天,现在 AI 早上自动把账拉好,你只管喝咖啡」 |
| MCN 数据岗 | 「老板群里要数据,Claude 一秒交,不用你切 10 个后台」 |
| 独立开发 | "I open Claude Code and it already knows my Stripe MRR. I never logged in." |

——这是营销层叙事,要在用户访谈拿到真句后替换。**不要自己编**(参考 [feedback-over-engineering](../.claude/projects/-Users-carl-Desktop-webXport/memory/feedback-over-engineering.md))。

---

## 7. 定价 & 包装

### 当前(**具体金额本文不抄**,写文案时现读 canon)
🔴 定价 canon = [scope.md「付费墙」节](scope.md):现行两档(月订阅 / 一次买断)+ 分销折扣价(站侧人工口径)+ 早鸟停售边界,全在那儿;代码里的值 = 扩展 `src/shared/pricing.ts` / 站侧 `lib/pricing.ts`。**这份 marketing doc 只写打法,不留价格数字**——留了就会跟改价漂开(2026-08 早鸟停售时全仓漏改一片,教训)。
- 结构:新用户两档二选一,没有第三档;老用户按注册时间保留改版前的早鸟买断价
- 无免费版;登录自动开 **7 天全功能试用** → 到期锁定 → 任一档解锁全部(MCP + 多设备云同步)
- 订阅无自动扣款、每月手动扫码续费;退款政策待定
- 对外口径模板:「装上先用 7 天,{月付价} 或 {买断价}」——两个占位符现从 canon 取

### TaskMagic 锚定对照
> ⚠️ 下表 webXport 侧的金额是 **2026-08-10 从 canon 抄下来的快照**,只为把对照算清楚。**改价必须回来同步这张表**,或者干脆现读 scope.md 重算。
| | TaskMagic | webXport |
|---|---|---|
| 入门 | $29/月,1000 credits | **¥29.9/月**,调用无限 |
| Pro | $79/月,4000 credits | **¥199 买断**,调用无限(只有这两档) |
| 单次构建成本 | 100-150 credits ≈ $4-6 | 0(只算用户时间) |
| 单次跑成本 | 10-20 credits ≈ $0.4-0.8 | 0 |

**等价文案**:「TaskMagic 跑 100 次自动化的钱($40-80),比 webXport 一次买断还便宜不了」——落笔时把买断价从 canon 填进去。

### 早期 LTD 仿造(**历史提案,非现行**——没采纳,现行档位以 canon 为准)
TaskMagic 在 AppSumo 上靠 $49 lifetime 喂大第一批种子用户,后续转 credits 制时被骂但用户基本盘已成。
**当时的中国版设想**:¥99 早鸟年付 + 终身锁价,限前 100 人。微信付款 + 手发激活码,符合 [CLAUDE.md MVP 阶段](../CLAUDE.md) 节奏。

---

## 8. 渠道策略(按 persona,按真实证据所在地)

### 画像 A(电商财务)
- **不在**:Twitter / r/ClaudeAI / 即刻
- **在**:知乎(回答「每天复制粘贴 Excel 怎么自动化」这类 10 年常青问题)、小红书(运营笔记区)、抖音 / 视频号(60 秒短视频:「我用 AI 把 10 个店铺的对账压缩到 5 分钟」)
- **冷启动动作**:在 [知乎问题 37597271](https://www.zhihu.com/question/37597271) 这种已有 300+ 回答的常青问题下,写一篇展示 webXport 解决该问题的实战回答

### 画像 B(MCN 数据岗)
- **在**:小红书(数据复盘 / MCN 运营 / 副业自动化标签)、B 站(自动化教程评论区)、即刻("AI 玩家"圈)
- **冷启动**:做 10 集短视频系列「我帮 XX 平台运营录一个 AI 工具」,每集 60 秒 + 真实平台

### 画像 C(开发者)
- **国内**:LINUX DO(在「token 烧得凶」类帖下温和回复 + 写一篇英文博客被引)、V2EX、即刻
- **国外**:**r/ClaudeAI**(发 demo 视频 + 「I'm tired of Browser Use eating my tokens」标题)、**r/mcp**(发到这个 subreddit 几乎是 must,52% MCP server 已死的情绪 + webXport 的「单用户、不锈 token」恰好对路)、Indie Hackers、Hacker News(等 SP 阶段再发,V1 上 HN 是浪费)、X(@thejeremyredman / @AnthropicAI 圈层)

### 内容钩子模板(直接抄 TaskMagic 的成功公式)
- TaskMagic 公式:**痛点情绪 → 「只要有这么个工具就好了」→ 「Say hello to X」**
- webXport 版:「你每天都在重复登 10 个后台 / 你每天都在帮 AI 打码 / 你每月都在为 Claude 烧 token —— 如果有个 AI 工具是 *你的浏览器自己提供的* 呢? —— 这就是 webXport」

---

## 9. TaskMagic 营销动作里**值得抄的**

1. **产品名 = 论点**(Task + Magic = "把任务变魔法")。webXport 名字偏功能向,可以考虑营销层用 sub-brand:**「webXport · 一录永逸」**
2. **Hero 三步阶梯**:Describe → Review → Run Forever。webXport 版:**录一次 → AI 知道了 → 永远调用**
3. **Pillars 3 个**:Predictable Pricing / Plain English / No App Left Behind。webXport 版:**买断一次就够 / 不写代码 / 你的 Chrome 已登的它全都能录**(买断价现从 canon 取)
4. **Social proof bar 写名字**:他们写 "Microsoft / Amazon / Salesforce" —— 哪怕只是个别员工用过。webXport 早期可以写「来自 LINUX DO / V2EX / 即刻的 AI 玩家正在使用」
5. **创始人亲自答客户**(Jeremy: "personally answering over 1,500 customer questions"——独立开发者在国内的等价物是**微信加好友、群里答**)
6. **稀缺锚定话术**:"Did you miss appsumo? Lock in tier 4 pricing for a limited time"——可对应「早鸟终身版已停售,现在是月付或买断两档」(2026-08-07 改版后的口径;具体金额现从 canon 取)

## TaskMagic 营销动作里**不能抄的**

1. ❌ 「Everything Zapier Does. Plus Everything It Can't.」——你不是 Zapier 替代,你是 AI 工具入口。抄了会跑偏定位
2. ❌ AppSumo LTD 模式——AppSumo 不收中国独立开发者,且 LTD 后续转月费很痛。**用微信激活码 + 早鸟终身锁价**等效(上面那条历史提案,非现行)
3. ❌ 「Inc. 5000 #263」这种社会证明——你 V1 阶段没有,不要硬装。**Show traction you actually have**(GitHub star / V2EX 帖讨论数 / 早鸟用户头像墙)

---

## 10. FAQ

### Q1:webXport 和 Browser Use / Anthropic Computer Use / OpenAI Operator / Codex computer use / Manus / Claude in Chrome 这些有什么差别?

**一句话**:它们卖的是 **AI 智力**(AI 越聪明越值钱),webXport 卖的是 **你的录制 + 你的浏览器**(AI 是不是最新版无所谓)。

**展开**:这些工具的共同模式是「**AI 每次现场看屏幕、自己决定点哪**」——像每次都派一个新员工坐你电脑前现学现做。每次都要重新看、重新想、可能犯错。**webXport 是反过来的**:你录一次,AI 之后只需要说"跑那个录好的",几百毫秒按播放键,不思考不烧 token。

| | AI 看屏幕决策类(Browser Use / Computer Use / Operator …) | webXport |
|---|---|---|
| 谁在动脑 | AI 每次现场判断 | 你录制那一次,之后不思考 |
| 每次跑要钱吗 | 烧 token,$0.5-5 一次 | 0 推理成本 |
| 速度 | 几十秒到几分钟 | 几百毫秒 |
| 用什么浏览器 | 厂商沙箱 / 数据中心 IP | 你日常 Chrome / 你家 IP |
| 能进你登录态吗 | 不能(要你交账号或现场登) | 你浏览器本来就登着 |
| 反爬风险 | 高(假浏览器 + 数据中心 IP) | 不在识别范围内 |
| 会不会点错 | 会(看走眼是常事) | 不会(就是回放) |

**Codex / Operator 比 Browser Use 离 webXport 更远**——它跑在 OpenAI 沙箱里、走 OpenAI 数据中心 IP、每次新会话从零开始。你淘宝 / 抖店 / 公司内部系统的登录态,它**根本碰不到**。

**唯一一类对 webXport 是真威胁的**:也做"录制 + 重放 + 给 AI 调用"的产品。目前已知 [Sangkwun/sandy](https://github.com/Sangkwun/sandy) 是开源早期项目。这条赛道目前没有强势玩家——这是 6-12 个月的时间窗口。

---

### Q2:为什么 webXport 不会触发反爬

这是任何想做这类产品的人首先会问的问题。诚实回答 + 给清楚的边界。

#### 它**结构上**就不在反爬识别范围里

反爬识别"机器 vs 真人"靠这几样,webXport 在每一项都和真人一致:

| 信号 | 通用 scraper / Browser Use / TaskMagic 云 Chromium | **webXport** |
|---|---|---|
| IP | 数据中心 / 代理池 → 高风险 | **你日常上网的家 / 办公 IP** |
| 浏览器指纹 | headless Chrome,navigator.webdriver=true,canvas/字体/音频指纹空 | **你的真 Chrome**——指纹和你昨天浏览淘宝时一模一样 |
| Cookie / Session | 新建会话 / 模拟登录 | **你已经登了 N 天的 session**,信任分满 |
| 操作节奏 | 毫秒级精准点击 | 录制是你真人速度,重放还加 **300-1500ms 随机抖动**([replayer.ts](../src/content/replayer.ts) `actionGapMs`) |
| 触发时间 | 凌晨批量跑 | 你白天 Chrome 开着的时段触发(扩展不开 Chrome 跑不了) |
| 跑批次数 | 一小时 1000 次 | **当前调度只支持每天 1 次**(`scheduler.ts` 写死 24h 周期),AI agent 手动调用也走你白天工作节奏 |

一句话:**webXport 不是"假装真人"——它就是你**。反爬看到的所有信号都是"老用户在白天日常使用",**没有任何可疑模式**。

#### 诚实边界(不过度承诺)

1. **频次不能拉太高**——白天本来不会一分钟点 100 次"导出",AI 调用 webXport 也别这么调。我们加 jitter 但不替你设硬上限。
2. **平台明文禁扩展 / RPA 的不能用**——比如某些银行后台、Cloudflare bot-fight 全开的平台。这是 TOS 问题,不是技术检测能解决的。
3. **不可逆操作直接拦了**——支付 / 删除 / 注销等动作被 [safety.ts](../src/shared/safety.ts) 红线拒绝。webXport 只做"取数据 + 可逆操作",反爬的高敏感动作天然不进来。

#### 用户该怎么使用(用户教育文案)

- ✅ 每天早上让 AI 跑一遍各店铺账单
- ✅ AI 偶尔问"昨天 XX 数据怎么样",随手查
- ❌ 让 AI 每 30 秒刷一次某后台监控某个数字
- ❌ 用同一脚本同时绑 50 个不同账号做矩阵抓取

---

## 11. 待验证 / 待用户拍板

1. **「磁石用户」是 A 还是 C?** A 流量大但付费意愿低、C 付费意愿强但盘子小。CLAUDE.md 说"任何用 AI agent 的人都是潜在客户",倾向 C 优先。**需要确认**
2. **中文 hero 选 V1/V2/V3 哪个?**(§5)
3. **海外 hero 主语用 "your AI" 还是 "Claude/Cursor"?** 后者 SEO 强但绑死生态
4. **「磁石内容」第一篇选哪个角度?** 候选:
   - (开发者向)「我看了 201 个 MCP server,然后写了一个能让 AI 看见你 Chrome 的」
   - (电商向)「我录了一次淘宝商家中心,然后 AI 每天早上自动给我发账单」
5. **海外目标客户访谈**:本调研没拿到 1:1 真实用户的"workflow + why webXport"原话(海外 agent 报告里 §3 画像是基于证据 + 推演)。**建议 launch 前做 3-5 个用户访谈把空白填上**
6. **是否做 Discord / 微信群?** TaskMagic 没做但靠创始人个人答疑活下来。建议**先微信群,不做 Discord**(海外用户 V2 再说)

---

## 信息来源(全部本调研已验证)

### TaskMagic 营销逆向
- [TaskMagic Homepage](https://taskmagic.com/)
- [AppSumo TaskMagic Reviews](https://appsumo.com/products/taskmagicai/reviews/)
- [Starter Story: Jeremy Redman](https://www.starterstory.com/taskmagic-breakdown)
- [Pickle Rooms · Jeremy Redman 创始人故事](https://picklerooms.com/blogs/origin-stories/jeremy-redman-s-taskmagic-the-app-changing-automation-for-non-technical-entrepreneurs)
- [Acquire.com · TaskMagic Usage-Based Pricing](https://blog.acquire.com/how-usage-based-pricing-reduced-churn-and-drove-growth/)
- [BlackBearMedia · TaskMagic Hands-On](https://blackbearmedia.io/taskmagic-review/)

### 中文用户痛点
- [实在智能 · 电商数据怎么导出](https://www.ai-indeed.com/encyclopedia/18430.html)
- [知乎问题 · 每天复制粘贴 Excel 怎么自动化](https://www.zhihu.com/question/37597271)
- [闪控猫 · 自媒体多平台管理痛点](https://shankongmao.com/content/news/27389)
- [LINUX DO · 半个月烧一千万 tokens](https://linux.do/t/topic/511526)
- [V2EX · MCP 协议现在是一坨💩](https://www.v2ex.com/t/1151230)
- [V2EX · MCP 虽好但有些槽要吐](https://www.v2ex.com/t/1135637)
- [知乎 · browser-use 没那么神吧](https://www.zhihu.com/question/15359059863)
- [知乎 · 用了半年影刀真面目](https://zhuanlan.zhihu.com/p/1977333712774508859)
- [Chrome 商店 · 小红书蒲公英导出](https://chromewebstore.google.com/detail/%E5%B0%8F%E7%BA%A2%E4%B9%A6%E8%92%B2%E5%85%AC%E8%8B%B1%E6%95%B0%E6%8D%AE%E5%AF%BC%E5%87%BA/bhiafckehgmadfgeijbkbfoojobpagfp)

### 海外 MCP 用户痛点
- [Hanzi · I gave my AI agent access to my real browser](https://dev.to/hanzi_li_a5de8de508242d14/i-gave-my-ai-agent-access-to-my-real-browser-heres-what-happened-3fh7)
- [Charles Chen · MCP is dead, long live MCP](https://chrlschn.dev/blog/2026/03/mcp-is-dead-long-live-mcp/)
- [RapidClaw · 52% of MCP servers are dead](https://rapidclaw.dev/blog/mcp-servers-dead-what-it-means-2026)
- [dev.to · I Graded 201 MCP Servers](https://dev.to/0coceo/i-graded-201-mcp-servers-the-most-popular-ones-are-the-worst-114i)
- [Atlassian · MCP OAuth has stopped working](https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/MCP-OAuth-has-stopped-working-a-few-days-ago/td-p/3145161)
- [Arsturn · OAuth in MCP is a hot mess](https://www.arsturn.com/blog/why-oauth-authentication-in-mcp-servers-is-a-hot-mess-and-how-to-fix-it)
- [HN · Anthropic Computer Use thread](https://news.ycombinator.com/item?id=41944637)
- [Stagehand#709 · Operator is Slow](https://github.com/browserbase/stagehand/issues/709)
- [browser-use#878 · Reducing token cost](https://github.com/browser-use/browser-use/discussions/878)
- [Sangkwun/sandy · Deterministic MCP replay](https://github.com/Sangkwun/sandy)
- [Skyvern · Browserbase vs Stagehand](https://www.skyvern.com/blog/browserbase-vs-stagehand-which-is-better/)

---

**文档维护**:营销主张更新前请回到 §11 待验证项,先填掉未验证的再调主文。
