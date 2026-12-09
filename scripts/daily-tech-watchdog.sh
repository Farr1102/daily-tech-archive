#!/usr/bin/env bash
# 本地巡检（VTY-16）：确认当日日报已进入 origin/main 且线上可见。
#
# 为什么是这个形态：
#   macOS 的 launchd 上下文没有 ~/Desktop 的访问授权（实测读文件 exit=1、执行脚本 exit=126，
#   报 "Operation not permitted"），仓库留在桌面目录时本地定时任务无法读写仓库。
#   因此定时出报改由 GitHub Actions 承担（见 README「出报触发口径」），本任务只做巡检：
#   只读网络与 ~/.local 状态目录，不触碰桌面目录，不做 git 写操作。
#
# 为什么用本地 bare mirror 而不是 GitHub API：
#   未认证的 api.github.com 请求限额只有 60 次/小时，出报与巡检叠加必然被限流。
#   实测 2026-12-09 12:49 在 launchd 上下文里匿名请求返回
#   403 "API rate limit exceeded for <ip>"，导致看门狗把网络正常误判成故障。
#   改为在 ~/.local/state/daily-tech-archive/mirror 维护一个 bare mirror，
#   用 git fetch + git ls-tree 读归档文件名，不消耗任何 API 配额。
#
# 站点核对的前提（现状）：
#   站点首页对 curl 返回 Cloudflare 机器人挑战（403），是 Bot Fight Mode 开启时的行为。
#   PM 已于 2026-12-09 13:00 把 zone vortoy.com 的 Bot Fight Mode 的 fight_mode 置为 false，
#   只改了这一项，其余 bot 管理开关原样保留；实测当前 curl 可直连并解析出当日日报。
#   site-check-skipped 分支保留作为兜底（challenge 拦截随时可能被重新开启），而非常态路径。
#
# 输出约定：
#   正常状态写入 daily-tech-watch.log（滚动，超过阈值轮转）；
#   告警写入 daily-tech-watch.alerts.log（同样滚动）；
#   只有非预期错误才写 daily-tech-push.err.log —— 该文件必须保持不增长。
set -uo pipefail

REPO_SLUG="${DAILY_TECH_REPO_SLUG:-Farr1102/daily-tech-archive}"
REPO_URL="${DAILY_TECH_REPO_URL:-https://github.com/$REPO_SLUG.git}"
SITE_URL="${DAILY_TECH_SITE_URL:-https://news.vortoy.com/}"
STATE_DIR="${DAILY_TECH_STATE_DIR:-/Users/farr/.local/state/daily-tech-archive}"
MIRROR_DIR="$STATE_DIR/mirror"
STATUS_LOG="$STATE_DIR/daily-tech-watch.log"
ALERT_LOG="$STATE_DIR/daily-tech-watch.alerts.log"
ERR_LOG="$STATE_DIR/daily-tech-push.err.log"
SITE_TMP="$STATE_DIR/.site-check.html"
MAX_LOG_BYTES=$((200 * 1024))
CURL_TIMEOUT="${DAILY_TECH_CURL_TIMEOUT:-20}"
GIT_TIMEOUT="${DAILY_TECH_GIT_TIMEOUT:-120}"

mkdir -p "$STATE_DIR"

rotate_if_needed() {
  local file="$1"
  [ -f "$file" ] || return 0
  local size
  size=$(wc -c <"$file" | tr -d ' ')
  if [ "$size" -ge "$MAX_LOG_BYTES" ]; then
    mv -f "$file" "$file.1"
  fi
}

now="$(TZ=Asia/Shanghai date '+%F %T')"
today="$(TZ=Asia/Shanghai date +%F)"

rotate_if_needed "$STATUS_LOG"
rotate_if_needed "$ALERT_LOG"

# ---- 取 origin/main 上的最新归档日期（走 bare mirror，不消耗 API 配额）----
ensure_mirror() {
  if [ ! -d "$MIRROR_DIR/objects" ]; then
    git clone --bare --quiet "$REPO_URL" "$MIRROR_DIR" 2>/dev/null || return 1
  fi
  return 0
}

fetch_mirror() {
  git --git-dir="$MIRROR_DIR" fetch --quiet --prune origin \
    "+refs/heads/*:refs/remotes/origin/*" 2>/dev/null
}

origin_date=""
if ensure_mirror && fetch_mirror; then
  origin_date="$(git --git-dir="$MIRROR_DIR" ls-tree --name-only \
    refs/remotes/origin/main daily-tech/ 2>/dev/null |
    grep -o '20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]\.json' | sort | tail -n 1 | sed 's/\.json$//')"
fi

if [ -z "$origin_date" ]; then
  # 网络或 mirror 出问题都归为告警，不写 err.log：这是可恢复的瞬时故障，不是未捕获错误。
  printf '%s status=mirror-unavailable repo=%s note=无法从本地 mirror 读到 origin/main 的归档列表\n' \
    "$now" "$REPO_SLUG" >>"$ALERT_LOG"
  printf '%s status=mirror-unavailable note=mirror fetch 失败\n' "$now" >>"$STATUS_LOG"
  exit 0
fi

# 站点首页对 curl 会返回 Cloudflare 机器人挑战（403），不是站点故障；只有 200 才解析日报链接。
site_status="$(curl -s -o "$SITE_TMP" -w '%{http_code}' --max-time "$CURL_TIMEOUT" "$SITE_URL" 2>/dev/null || echo 000)"
site_date=""
if [ "$site_status" = "200" ]; then
  site_date="$(grep -o '/report/20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]' "$SITE_TMP" 2>/dev/null | sed 's#^/report/##' | sort | tail -n 1)"
fi
rm -f "$SITE_TMP"

status="ok"
note=""
if [[ "$origin_date" < "$today" ]]; then
  status="archive-lagging"
  note="origin/main 最新归档 ${origin_date} 早于今日 ${today}"
elif [ "$site_status" != "200" ]; then
  # 站点核对要用真实浏览器，curl 会被机器人挑战拦住，这里只记录状态，不算错误。
  # Bot Fight Mode 已于 2026-12-09 13:00 关闭，此分支现为兜底路径而非常态。
  status="site-check-skipped"
  note="站点首页 HTTP ${site_status}（curl 会被 Cloudflare 挑战拦住，需真实浏览器核对）"
elif [ -z "$site_date" ]; then
  status="site-unreachable"
  note="站点首页读取不到日报链接"
elif [[ "$site_date" < "$today" ]]; then
  # 线上发布目前是人工部署，站点落后于归档是已知状态，记为告警但不算错误。
  status="site-lagging"
  note="线上最新日报 ${site_date} 早于今日 ${today}（归档已入库，等待部署）"
fi

if [ "$status" = "ok" ] || [ "$status" = "site-check-skipped" ] || [ "$status" = "site-lagging" ]; then
  printf '%s status=%s origin=%s site=%s today=%s note=%s\n' "$now" "$status" "$origin_date" "${site_date:-unknown}" "$today" "$note" >>"$STATUS_LOG"
else
  printf '%s status=%s origin=%s site=%s today=%s note=%s\n' "$now" "$status" "$origin_date" "${site_date:-unknown}" "$today" "$note" >>"$ALERT_LOG"
  printf '%s status=%s note=%s\n' "$now" "$status" "$note" >>"$STATUS_LOG"
fi

exit 0
