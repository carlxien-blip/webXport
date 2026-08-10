# webXport

> **把你已登录的 Chrome 变成 AI 的「私人工具箱」。**
> 你在小红书 / 抖音 / 天猫后台**录一次**「下载某天的数据」，AI 之后用 MCP 调一句话，**任意日期 / 任意条件**的报表就到你 Downloads 里。
>
> 不是「AI 看你屏幕替你点」（那是 Browser Use 干的事，慢、贵、不稳）——
> 是「你给 AI 一把钥匙」（用一次录制换永久免 LLM 推理调用，毫秒级响应）。

<!-- TODO: 在这里放一个 30 秒的 GIF：
     打开 popup → 点"开始录制" → 在小红书页面操作 → 点保存
     → 切回 popup → 改个日期 → 点"立即运行" → 看到文件下载完成 -->

![demo](./screenshots/hero.gif)

---

## 你的真实场景

**场景 1：每天下班前手动登 3 个后台下报表**
小红书千帆 → 选昨天 → 下载。抖店罗盘 → 选昨天 → 下载。天猫生意参谋 → 选昨天 → 下载。20 分钟过去了。
→ **用 webXport**：录一次，设个"每天 18:00 自动跑"。文件自动归档到 `Downloads/webxport/{脚本名}/{日期}.xlsx`。每天 0 点击。

**场景 2：你在用 Claude / Cursor，想让 AI 看你后台数据**
现在你只能复制粘贴：登录平台 → 下载 xlsx → 上传给 AI → 等它解析 → 问问题。
→ **用 webXport**：在 Cursor / Claude Code 里直接问"昨天小红书的数据怎么样"。AI 通过 MCP 自动调用你录的脚本，数据进上下文，秒回。

**场景 3：你想要"上周 vs 上上周"的同期对比**
平台后台只能选一个时间段；你得下载两次再合并。
→ **用 webXport**：AI 调用同一个脚本两次，传两个日期参数，自己合并。

---

## 为什么它不会像 RPA 那样三天两头挂

传统 RPA / 影刀 / Selenium 录的是**点击坐标**——按钮换了位置 / 文字改了一个字 / 弹窗多了一层就废。

webXport 不在乎按钮长什么样。**只要平台还能给你下载数据，我们就能给你下载**——平台改版界面 / 加弹窗 / 换主题都不影响。

极少数情况平台改了底层接口，那就**重录一次，1 分钟**搞定。这种事每个平台一年也就一两回。

---

## 现在哪些平台稳了？

| 平台 | 状态 | 备注 |
|---|---|---|
| **小红书千帆推广 / 聚光 / 创作者中心 / ark 数据中心** | 🟢 完全稳定 | 自动刷新 x-s / x-t 签名（借页面里的 `_webmsxyw`） |
| **天猫生意参谋（自助分析取数报表）** | 🟢 完全稳定 | 纯 cookie 鉴权，浏览器自动续 |
| **抖店罗盘** | 🟢 完全稳定 | 自动刷新 a_bogus / msToken（借页面里的 bdms） |
| **其它平台**（京东京麦 / 阿里千牛 / 视频号助手 / 美团 / 1688 / 拼多多 / ...） | 🟡 待适配 | 我们手上**没有**这些平台的商家账号 |

**想让我们适配新平台**：[加微信群](#联系--反馈) 给我们一个**测试账号**（最好是不要紧的子账号），多数平台 1-2 天能适配好。

适配过的平台**所有用户都能用**——你帮我们打通一个平台，等于帮全群里所有人解决一个痛点。

---

## 30 秒上手

1. **装扩展**：下载 [最新版 zip](./release)，Chrome `chrome://extensions/` → 开开发者模式 → 拖进去
2. **录一次**：打开你已登录的后台页面（比如小红书千帆）→ 点 webXport 的「开始录制」→ 在页面里走一遍「选日期 → 点下载」的操作 → 点「保存」
3. **跑一次验证**：popup 里找到刚录的脚本 → 点「立即运行」→ 等几秒看文件下来了没
4. **（可选）设定时**：脚本详情里设个时间，比如「每天 09:00」
5. **（可选）让 AI 调用**：装 MCP server（一行命令），Claude Code / Cursor 就能调你所有脚本

---

## 付费

> **具体价格本文不抄**（抄了就会漂）：人读的定价 canon = [docs/scope.md「付费墙」节](docs/scope.md)；
> 扩展代码里的值住 `src/shared/pricing.ts`（唯一家），站侧住 webxport-site `lib/pricing.ts`。改价三处同步。

- **没有免费版**（v0.3.2 起）：所有用户必须登录（邮箱 magic link），登录自动开 **7 天全功能试用**——全部功能都能用，含 MCP 接入 + 多设备云同步。
- 试用到期后扩展锁定，**月订阅** 或 **一次买断**（二选一）解锁全部；两档具体金额见准本。
- **老用户**：新价上线之前已注册的，保留改版前的早鸟买断价（按注册时间算），存量 license 继续有效。
- 后端不可达 / 校验暂时失败 → **7 天宽限期**，不会因为我们的机器抖一下停掉你的定时导出。
- **退款政策待定**——订阅制下的语义还没定，见准本。

**为什么不按调用次数收费**：因为我们的成本不随你调用次数涨（没 LLM 推理）。固定档位 = 心智简单 + 用得越多越划算。

---

## 这不是什么（别搞混了）

| 工具 | 它的事 | 我们的事 |
|---|---|---|
| **影刀 / UiPath / 按键精灵** | 模拟点击的 RPA | UI 改版我们不挂 |
| **Browser Use / Claude Computer Use / Stagehand** | AI 实时读屏 + 决策 | AI 用你给它的工具，不读屏 |
| **Selenium / Playwright / 爬虫** | 写代码 + 维护 selector | 你点几下录制，不写代码 |
| **简道云 / 飞书表格 / Power BI** | 分析数据 | 把数据**喂到**它们 / AI 嘴边，不抢分析的活 |

**简单说**：我们不跟 Excel 抢分析，不跟 Claude 抢 AI，不跟通用 agent 抢"看屏决策"。我们做一件别人都不做好的事——**把你浏览器里的登录态后台数据，喂给你已经付了钱的 AI / Excel / 任何工具**。

---

## 安装

### 扩展（5 分钟）

```bash
# 1. 下载最新版本
wget https://github.com/<your-handle>/webXport/releases/latest/download/webxport-extension.zip
unzip webxport-extension.zip -d webxport-extension

# 2. 加载到 Chrome
# 打开 chrome://extensions/
# 右上角开"开发者模式"
# 点"加载已解压的扩展程序" → 选 webxport-extension 文件夹
```

或者图形化操作：直接拖 zip 进 `chrome://extensions/`（开了开发者模式之后）。

### MCP server（试用期内 / 已付费，让 AI 调用，5 分钟）

```bash
# 假设你装了 Claude Code
git clone https://github.com/<your-handle>/webXport.git
cd webXport/mcp-server
npm install && npm run build
claude mcp add webxport node $(pwd)/dist/index.js -s user
```

之后在 Claude Code 里输入 `/mcp` 应该能看到 `webxport` 已连接。

试一句：
```
> 列出我的所有 webxport 脚本
> 用昨天的日期跑「小红书千帆数据」
```

---

## 隐私

- ✅ 数据**全部本地**——脚本存 `chrome.storage.local`，文件存 `Downloads/`，运行历史存本地
- ✅ **不收集**邮箱 / 手机号 / 浏览历史 / 用户身份
- ✅ **不上传**任何录制内容到我们服务器（云同步是**端到端用户主动同步**，不是被动上传）
- ✅ **不调任何 LLM**——主链路零 AI、零 token 费用、零外部 API
- ✅ **开源可审**：所有逻辑公开，欢迎提 issue / PR

完整隐私政策：[docs/privacy-policy.md](./docs/privacy-policy.md)

---

## 常见问题

**Q：和影刀比有什么优势？**
A：影刀是 RPA——录的是点击坐标，UI 改一改就废。我们抓的是后端 API，平台改 UI 完全不影响。**而且脚本数量不限**，影刀按脚本数分档。

**Q：和 Browser Use / Computer Use 比？**
A：那些是「AI 实时看屏决策」——慢、贵、不稳，每次调用都要烧 LLM token。我们是「AI 用你预录的工具」——0 LLM 推理、毫秒响应。同样的事我们快 100 倍，便宜 1000 倍。

**Q：能不能让 AI 帮我分析数据？**
A：能，但分析是 AI 的活、不是我们的活。你装个 Claude Code / Cursor，让 AI 调用 webXport 拿数据 → AI 自己分析 → 回答你。我们专心做数据接入，分析交给你已经付费的 AI 工具。

**Q：脚本会不会经常挂？**
A：平台改界面**完全不影响**——按钮搬家、颜色换了都不挂。平台改底层（一年一两次）会挂，**重录 1 分钟**搞定。如果是平台整体安全策略升级（小红书 / 抖店那种），我们修一个补丁，**所有用户一起受益**。

**Q：定时任务 Chrome 关了还跑吗？**
A：不跑。Chrome 没开 = 没法跑。这是 Chrome 扩展的基本约束。**所以建议放在你日常使用的 Chrome 里**，定时任务设在你通常电脑开着的时段。

**Q：能下到 Excel 之外的地方吗（比如 OneDrive / 飞书云空间）？**
A：当前只能下 `Downloads/` 子目录（Chrome 扩展 API 限制）。如果你的 OneDrive / iCloud 同步了 `Downloads` 那就跟着同步走。

**Q：支持 Edge / Firefox 吗？**
A：Edge 计划上架（同样基于 Chromium，几乎无修改）。Firefox 不支持（Manifest V3 实现不一致）。

**Q：能开发票吗？**
A：现阶段人工对接：加微信付款，我手动开普票。规模化之后接 Creem / Paddle 自动开。

---

## 路线图

- **已完成 (P1)**：单用户跑通——扩展 + 本地 MCP 全功能可用
- **已完成 (P2)**：后端 + license + 付费墙 + 跨设备脚本云同步（付费墙 v0.3.2 起生效，无免费版）
- **更远 (V2)**：Edge 上架 / 国际版（Shopify / HubSpot / Salesforce）/ 多用户协作（探索）

详细决策记录：[docs/decisions.md](./docs/decisions.md)。永远不做的清单（防止以后又被提议）：[docs/scope.md#永远不做](./docs/scope.md)。

---

## 联系 / 反馈

- **遇到 bug / 想录的平台没适配**：[GitHub Issues](https://github.com/<your-handle>/webXport/issues)
- **加微信群** (用户答疑 + 付款开通)：扫码 → 备注 "webxport"

![wechat-group](./screenshots/wechat-qr.png)

---

## 开源协议

MIT。代码可审、可 fork、可商用。但请勿**整包改名上架商店冒充原版**——会很尴尬。
