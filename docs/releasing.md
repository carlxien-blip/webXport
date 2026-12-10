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
   - 项目根 `.env` 的 `NPM_TOKEN` 可能已经过期；失效后不要再用它覆盖新登录。先恢复 npm 登录并现场检查账号。
   - `whoami` 成功只证明登录有效。发布还需账号双重验证或具备发布权限的专用 granular token；凭证权限限本包，组织无权限。凭证更新按实际原权限与授权范围执行，不在文档/仓库保存密钥。依据：[npm 发布验证要求](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/)。
3. `npm publish --access public`
4. **核验公开可用**：`npm view @webxport/mcp@新版本 version dist --json --prefer-online`，再下载公开 tarball 与本地包对账。npm 若返回 PUT `202` 和正在处理提示，即使 CLI 打印 `+ 包名@版本`、退出 `0`，仍可能尚不可安装；等待扫描完成，不重复发布同版本。处理机制见 [npm 官方维护者说明](https://github.com/orgs/community/discussions/203413)。
5. 扩展依赖 server 的新协议能力(如 pong 判活)时,server 必须先发、且 ≥ 扩展所需版本
6. 扩展升级指针以生产 `public/extension-version.json` 为起点追加，保留旧更新历史。下载页会在构建时引入它，必须同步构建并验证实际下载页与非空 ZIP；不能只更新 JSON。站点部署不得执行现有 `deploy.sh` 的生产数据库迁移或删除同步。
   - 独立目录构建后搬 `.next`，须在与生产相同层级的目录实际启动验证。Turbopack 会为外部模块生成相对符号链接，搬目录后可能失效；检查 `.next/node_modules` 内链接，必要时改为同一现有依赖的绝对路径，不能只验证原构建目录能启动。
