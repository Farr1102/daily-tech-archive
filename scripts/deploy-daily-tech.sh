#!/usr/bin/env bash
# 发布口径：归档提交 -> 线上出现当日日报（VTY-16 AC-05）。
#
# 用法（必须在有桌面目录访问权的交互式 shell 里执行，launchd 上下文不行）：
#   bash scripts/deploy-daily-tech.sh
#
# 前提：
#   1. 归档已经提交并推送到 origin/main；
#   2. wrangler 已登录（npx wrangler whoami 可看到账号与 workers:write 权限）；
#   3. 依赖已安装（npm ci）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="${DAILY_TECH_REPO_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
CONFIG="${DAILY_TECH_WRANGLER_CONFIG:-wrangler.jsonc}"

cd "$REPO_DIR"

echo "== 仓库状态 =="
git rev-parse --short HEAD
git log -1 --pretty='%h %ad %s' --date=iso-strict

echo "== 构建并部署 =="
npm ci
npm run cf:deploy

echo "== 最新部署版本 =="
npx wrangler deployments list --config "$CONFIG" | head -n 20

echo "== 线上核对 =="
echo "打开 https://news.vortoy.com/report/$(TZ=Asia/Shanghai date +%F) 确认当日日报已出现；"
echo "首页 https://news.vortoy.com/ 应列出当日日报入口。"
