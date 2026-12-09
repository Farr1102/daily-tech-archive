#!/usr/bin/env bash
# 构建与部署互斥锁（VTY-18 收尾）。
#
# 背景：同一个仓库里 next build 与 opennext build 不能并发。两个进程会
# 互相清理 .next，报错为 .next/required-server-files.json 的 ENOENT 或
# EISDIR，而 next build 本身其实是成功的。2026-12-09 13:11 手动部署与
# 13:05 例行部署并发时命中过 ENOENT，14:28 复跑测试脚本时命中过 EISDIR。
#
# 用法：
#   bash scripts/deploy-lock.sh <锁名> <命令...>
#
# 锁用 mkdir 原子创建目录实现：mkdir 是原子的，同一时刻只有一个进程能建成，
# 失败者直接跳过而不是排队，避免两个进程轮番进来。macOS 默认没有 flock，
# 所以不用 flock。目录内写 pid 文件，便于识别持有者、排查异常残留。
#
# 退出码：
#   0   命令执行完毕
#   75  锁被占用，本轮跳过（EX_TEMPFAIL）
#
# 锁名对应的路径（可用 DAILY_TECH_LOCK_ROOT 覆盖根目录）：
#   build  -> /tmp/daily-tech-archive-build.lock   保护 .next
#   deploy -> /tmp/daily-tech-archive-deploy.lock  保护整轮部署
#
# 注意：deploy 锁与 PM 手动部署脚本用的是同一个路径，两个入口因此互斥。
set -uo pipefail

LOCK_ROOT="${DAILY_TECH_LOCK_ROOT:-/tmp}"
LOCK_NAME="${1:-}"
if [ -z "$LOCK_NAME" ]; then
  echo "用法：bash scripts/deploy-lock.sh <锁名> <命令...>" >&2
  exit 2
fi
shift

LOCK_DIR="$LOCK_ROOT/daily-tech-archive-$LOCK_NAME.lock"

lock_owner() {
  cat "$LOCK_DIR/pid" 2>/dev/null || true
}

release_lock() {
  # 只删自己持有的锁。pid 文件与目录一起清掉，不留死锁。
  rm -f "$LOCK_DIR/pid" 2>/dev/null
  rmdir "$LOCK_DIR" 2>/dev/null
}

# 同一进程链上的重入：锁被本进程链上的祖先持有时直接放行，不再重复取锁，
# 也不释放祖先的锁（锁由祖先负责释放）。
# 嵌套调用需要重入：cf:deploy 先取 build 锁，opennext 内部又执行 npm run build，
# 那次调用是同一条进程链上的重入，不该被自己挡住（2026-12-09 13:36 自锁）。
# 别人的锁（非祖先持有）仍然拦下，退出码 75。
holder_is_ancestor() {
  local holder="$1" pid="$$" guard=0
  [ -n "$holder" ] || return 1
  while [ -n "$pid" ] && [ "$pid" != "0" ] && [ "$pid" != "1" ] && [ "$guard" -lt 64 ]; do
    if [ "$pid" = "$holder" ]; then
      return 0
    fi
    pid="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
    guard=$((guard + 1))
  done
  return 1
}

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  owner="$(lock_owner | tr -d '[:space:]')"
  if [ -n "$owner" ] && holder_is_ancestor "$owner"; then
    echo "重入放行：${LOCK_NAME} 锁已由本进程链持有（pid $owner），不重复取锁。"
    exec "$@"
  fi
  if [ -n "$owner" ]; then
    echo "跳过本轮：已有 ${LOCK_NAME} 在进行（锁：$LOCK_DIR，持有进程 pid $owner）。"
  else
    echo "跳过本轮：已有 ${LOCK_NAME} 在进行（锁：$LOCK_DIR，持有进程未知）。"
  fi
  echo "  原因：同一个仓库里 next build 与 opennext build 必须串行，否则会互相清理 .next。"
  echo "  如确认无进程在跑，可手工清理：rmdir $LOCK_DIR"
  exit 75
fi

echo "$$" > "$LOCK_DIR/pid"
trap release_lock EXIT INT TERM

"$@"
status=$?

exit $status
