# 发版 · releasing

webXport 是**两个独立制品、各自独立版本号**,发版必须一起想:

- **Chrome 扩展** —— `manifest.json` 的 version(如 0.3.44)
- **MCP server** —— `mcp-server/package.json` 的 version(如 0.3.5)→ 发到 npm `@webxport/mcp`,用户经 `npx -y @webxport/mcp` 获取

## 反复踩过的坑

server 代码改了、`mcp-server/package.json` 也 bump 了,但**忘了 `npm publish`** → 用户 npx 永远只拿到旧 server → 表现为「插件更新后连不上」。

典型案例:0.3.5 的 ping/pong 自动重连修复在仓库里躺了好几天没发,用户卡在 0.3.4 半开连接(2026-06-23 才补发)。

## 发版自查清单

1. 动了 `mcp-server/` 代码?→ bump `mcp-server/package.json` 的 version
2. `cd mcp-server && npm whoami` 应为 `carlxien`
   - token 在本项目根 `.env` 的 `NPM_TOKEN`(已 gitignore);失效就重设:
     `npm config set //registry.npmjs.org/:_authToken "$NPM_TOKEN"`
3. `npm publish --access public`
4. `npm view @webxport/mcp version --prefer-online` 确认线上已变(刚发时 CDN 有几分钟延迟属正常)
5. 扩展依赖 server 的新协议能力(如 pong 判活)时,server 必须先发、且 ≥ 扩展所需版本
