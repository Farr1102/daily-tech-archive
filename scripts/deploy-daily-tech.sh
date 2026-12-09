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
#
# 并发约束：同一个仓库里 next build 与 opennext build 必须串行（VTY-18 收尾）。
# 两个构建进程同时跑会互相清理 .next，报错为 .next/required-server-files.json
# 的 ENOENT 或 EISDIR，但 next build 本身其实没失败。
# 因此本脚本与 PM 的手动部署脚本共用同一把锁：
#   /tmp/daily-tech-archive-deploy.lock
# 取不到锁就跳过本轮，不排队等待，避免两个进程轮番进来。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="${DAILY_TECH_REPO_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
CONFIG="${DAILY_TECH_WRANGLER_CONFIG:-wrangler.jsonc}"
LOCK_FILE="${DAILY_TECH_DEPLOY_LOCK:-/tmp/daily-tech-archive-deploy.lock}"

cd "$REPO_DIR"

# 抢锁。mkdir 是原子的，同一时刻只有一个进程能拿到。
if ! mkdir "$LOCK_FILE" 2>/dev/null; then
  echo "== 已有部署在进行（锁：$LOCK_FILE），本轮跳过 =="
  echo "如确认无其他部署进程，手工清理：rmdir $LOCK_FILE"
  exit 0
fi
# 无论成功失败都释放锁，否则一次崩溃会把后续部署全部卡住。
cleanup() {
  rmdir "$LOCK_FILE" 2>/dev/null || true
}
trap cleanup EXIT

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
echo "证据需三项齐全：Worker 版本号 + 绑定归档日期 + 该归档 JSON 的 generatedBy 值。"
