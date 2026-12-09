#!/usr/bin/env bash
set -euo pipefail

# 仓库位置从脚本自身推导，仓库搬家后不再失效；仍可用 DAILY_TECH_REPO_DIR 覆盖
#
# 注意：launchd 拉起的进程没有 ~/Desktop 的访问授权（VTY-16 实测：读文件 exit=1、
# 执行仓库脚本 exit=126，报 Operation not permitted），所以这个脚本只能在交互式
# shell 里手动跑；定时出报与推送由 GitHub Actions 承担，见 README「出报触发口径」。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="${DAILY_TECH_REPO_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
BRANCH="${DAILY_TECH_BRANCH:-main}"
REMOTE="${DAILY_TECH_REMOTE:-origin}"

export PATH="/Users/farr/.nvm/versions/node/v24.18.0/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}"

LOCK_DIR="${TMPDIR:-/tmp}/daily-tech-archive-git-push.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "another push is already running"
  exit 0
fi
trap 'rmdir "$LOCK_DIR"' EXIT

cd "$REPO_DIR"

git remote set-url "$REMOTE" git@github.com:Farr1102/daily-tech-archive.git
git fetch "$REMOTE" "$BRANCH"
git pull --rebase --autostash "$REMOTE" "$BRANCH"

find daily-tech -maxdepth 1 \( -name '*.md' -o -name '*.json' \) ! -name '.push-request.json' -exec git add -- {} +

if git diff --cached --quiet -- daily-tech; then
  echo "no daily-tech changes to commit"
else
  report_date="${DAILY_TECH_REPORT_DATE:-}"
  if [ -z "$report_date" ]; then
    report_date="$(find daily-tech -maxdepth 1 -name '????-??-??.json' -print | sed 's#^daily-tech/##; s#\.json$##' | sort | tail -n 1)"
  fi
  if [ -z "$report_date" ]; then
    report_date="$(date +%F)"
  fi
  git -c user.name='Farr1102' -c user.email='Farr1102@users.noreply.github.com' commit -m "chore: archive daily tech report ${report_date}"
fi

git push "$REMOTE" "$BRANCH"
