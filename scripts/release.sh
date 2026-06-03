#!/usr/bin/env bash
# 一条命令发版：tests → type check → build → zip → 上传到服务器。
#
# 用法：
#   1. 先手动改 manifest.json 的 "version"（这一步保留人工，避免误发）
#   2. （可选）改 ~/Desktop/webxport-site/public/extension-version.json 的 changelog
#   3. ./scripts/release.sh
#
# 凭证：从环境变量 WXP_SSH_PASS 读 SSH 密码。没设置就交互式 prompt。
# 推荐 ~/.zshrc 里加 `export WXP_SSH_PASS='...'`（密码在
# ~/.claude/projects/-Users-carl-Desktop-webXport/memory/server-ssh-access.md）。
#
# 为什么不自动 bump 版本号：v0.3.6 的 ¥99→¥49.9 这种发布需要人工判断
# 哪些改动凑成一版，自动 bump 反而是负担。

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
REPO_ROOT="$(pwd)"
SITE_PUBLIC="$HOME/Desktop/webxport-site/public"

VERSION=$(grep -E '"version"' manifest.json | head -1 | sed -E 's/.*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/')
if [ -z "$VERSION" ]; then
  echo "❌ 没在 manifest.json 里读到 version" >&2
  exit 1
fi
ZIP_NAME="webxport-${VERSION}.zip"

step() { echo; echo "▶ $*"; }

step "version = ${VERSION}（如果不对先改 manifest.json）"

step "1/4 跑测试（68+ 项，含 inTabReplay 守门 + 漂移检测）"
npx vitest run

step "2/4 type check + build"
npm run build

step "3/4 打包 $ZIP_NAME"
rm -f "$ZIP_NAME"
( cd dist && zip -rq "../$ZIP_NAME" . -x "*.DS_Store" )
SIZE_KB=$(( $(stat -f%z "$ZIP_NAME" 2>/dev/null || stat -c%s "$ZIP_NAME") / 1024 ))
echo "  ✓ $ZIP_NAME (~${SIZE_KB} KB)"

# 同时放一份到 webxport-site/public/，方便本地下载页测试 + 守 deploy.sh 不再误删
if [ -d "$SITE_PUBLIC" ]; then
  cp "$ZIP_NAME" "$SITE_PUBLIC/"
  echo "  ✓ 同步到 $SITE_PUBLIC/$ZIP_NAME"
fi

step "4/4 上传到生产服务器"
if [ -z "${WXP_SSH_PASS:-}" ]; then
  read -srp "SSH password for root@39.105.33.77: " WXP_SSH_PASS
  echo
fi
export SSHPASS="$WXP_SSH_PASS"

if ! command -v sshpass >/dev/null; then
  echo "❌ 缺 sshpass：brew install hudochenkov/sshpass/sshpass" >&2
  exit 1
fi

sshpass -e scp -o StrictHostKeyChecking=accept-new \
  "$ZIP_NAME" \
  "root@39.105.33.77:/var/www/webxport-site/public/$ZIP_NAME"

# Next.js 需要重启才能 serve 新加的静态文件（dev mode 实时，prod 不是）
sshpass -e ssh -o StrictHostKeyChecking=accept-new root@39.105.33.77 \
  "pm2 restart webxport-site >/dev/null"

# 验证线上能拿到
sleep 1
URL="https://webxport.cn/$ZIP_NAME"
CODE=$(curl -s -o /dev/null -w "%{http_code}" "$URL")
if [ "$CODE" = "200" ]; then
  echo "  ✓ $URL → 200"
else
  echo "  ✗ $URL → ${CODE}（线上没拿到，检查 nginx/caddy/pm2）" >&2
  exit 1
fi

echo
echo "✅ $ZIP_NAME 已发版"
echo
echo "下一步："
echo "  1. 改 webxport-site/public/extension-version.json 把 latest 改成 $VERSION 并加 changelog"
echo "  2. cd ~/Desktop/webxport-site && ./scripts/deploy.sh（部署网站让用户 popup 看到新版提示）"
