# webXport

> Chrome 插件。**把用户的 Chrome 变成 AI agent 的「私人工具箱」**——在已登录的平台后台录一次操作，webXport 把它变成 AI 能通过 MCP 调用的「工具」（可传任意参数：日期 / 范围 / 过滤）。用一次录制换永久免 LLM 推理调用，复用 Chrome 里所有登录态。

> 本文件是索引,只放定位 + 红线 + 写代码必守的约束。细节都在 `docs/`,改范围前先更新对应文档并和用户对齐。

## 📍 准本指针 + 读法(接进度先读这一节 —— 读 live,别信本地散稿/时间戳)

> Buddy 模式:不抄状态,只存"去哪读 + 怎么读"的指针,每次现场读。

- **① 准本在哪**:本 git 仓库(代码即真相)。范围/定价/边界 → `docs/scope.md`;扩展与 mcp-server 各自独立版本号。
- **② 怎么读**:`git -C /Users/carl/Desktop/webXport log --oneline -10` 看最近做了啥、`git status` 看在飞的改动;细节进 `docs/`。
- **③ "上次停在哪/待办"的家**:`STATUS.md`(Carl 确认过的当前状况+待办,sign-off 后回写)+ git log 看已做。

## 心智模型（不要再走偏）

webXport = 「**用户定义工具的 MCP server**」。类比 Stripe MCP / GitHub MCP——webXport 让 AI 调用「用户在自己 Chrome 上预录的登录态后台数据导出」。

它**不是**通用浏览器 agent（Browser Use / Computer Use / Stagehand）、RPA（影刀 / 按键精灵）、爬虫（Selenium / Playwright）。

AI **永远在调用方,不在产品里**。讨论中冒出「加 AI 进来读页面 / 让插件自己识别按钮 / 集成 GPT 总结」——回这一节。定位的战略意义见 [`docs/scope.md`](docs/scope.md)。

## 产品红线（违反前先和用户对齐）

插件驻在用户日常 Chrome 里、复用所有登录态——这是命根子,所有设计服从它:

- ❌ 不自动登录、不存密码、不做 cookie 注入
- ❌ 不做「无头模式」或「独立浏览器」
- ❌ 扩展不内置任何 AI 能力,自身不发起 LLM 调用
- ❌ 不做「官方脚本库 / 内置模板」——脚本永远用户自己录
- ❌ 不执行不可逆动作——执行前必过 `src/shared/safety.ts` 关键字检查

## 发版红线

🔴 **改了扩展或 server,必须检查 mcp-server 要不要同步 `npm publish`**——扩展和 server 是两个独立制品、各自版本号;漏发 server 用户 npx 只拿旧版 = 「插件更新后连不上」(踩过多次)。清单 + token 用法 → [`docs/releasing.md`](docs/releasing.md)。

## 产品形态与商业模式

核心 = Chrome 扩展 + MCP server（本地 stdio + WebSocket bridge）+ 后端（账号 / license 校验 / 脚本云同步）。AI agent 是消费方,用户自己接。

付费墙、定价、试用、收款方式 → 见 [`docs/scope.md`](docs/scope.md)。

## 仓库结构

```
src/shared/      共享: types / messages / safety / selector
src/content/     注入目标 tab: recorder / replayer / index
src/background/  Service Worker: index / storage / runner / scheduler / downloads
src/popup/       弹窗 UI（React）
mcp-server/      MCP server: index / tools（4 工具）/ ws-bridge
backend/         账号 + license + 云同步
docs/            scope（范围）/ decisions（决策日志, ADR）/ 其他
_legacy/         旧 Python+CDP 实现——值得读,绝不要改
```

## 技术栈

Manifest V3 · TypeScript · Vite + @crxjs/vite-plugin · React + Tailwind · chrome.storage.local。
新增依赖 / 改 `manifest.json` / 改架构 → 先和用户对齐。

## 关键设计约束（写代码必守）

- **选择器**:录制存 CSS / xpath / 文本 / 父链,重放按优先级回退。全失败就报错让用户重录,不模糊猜测。
- **只录主动事件**:`click` / `keydown` / `input` / `change` / `submit`,不录 `mouseover` / `mousemove` / `scroll`。
- **等待**:用录制时的 DOM 稳定信号(MutationObserver 静默 + fetch 队列空)自动 wait,不写固定 `sleep`。
- **不可逆红线**:目标元素可见文本含 `删除/移除/支付/付款/确认提交/退款/解绑/注销` → 直接拒绝。集中在 `src/shared/safety.ts`。
- **文件归档按业务时间**:从下载文件名提取日期,不用 `new Date()` 当目录名。
- **失败优先报错**:除非可证幂等,失败就停,不默认重试。

## 编程规范

总原则:偏向谨慎,牺牲速度;琐碎任务自行判断。参考 [Karpathy LLM 写代码常见坑](https://github.com/forrestchang/andrej-karpathy-skills)。

不写防御性代码 / 不写解释 WHAT 的注释 / 不留 backwards-compat 残留 / 不为假想需求加抽象 / 不无中生有 fallback / 不擅自加依赖 / 不擅自加测试 / 不擅自重写重构旧代码。

## 工作流惯例

每个功能单元一个 commit;不擅自 `git push` / 创 PR;修 bug 定位根因不打补丁。
