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

# 判断持锁进程是否还活着。
# 用 ps 而不是 kill -0：kill -0 对属于其他用户的进程返回 EPERM，也是非零退出，
# 分不清「进程不存在」与「进程在但没权限」；ps -p 对存在的进程返回 0、对不存在的
# 返回非零，正好合适。
holder_alive() {
  local holder="$1"
  [ -n "$holder" ] || return 1
  ps -p "$holder" >/dev/null 2>&1
}

# 取锁。最多试三次：清理陈旧锁后可能刚好被另一个进程抢走，那就再判定一次。
# 返回 0 = 已取到锁；1 = 别人持有且持有者活着；2 = 无法判定。
acquire_lock() {
  local owner attempt=0
  while [ "$attempt" -lt 3 ]; do
    attempt=$((attempt + 1))
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      echo "$$" > "$LOCK_DIR/pid"
      return 0
    fi

    owner="$(lock_owner | tr -d '[:space:]')"
    if [ -z "$owner" ]; then
      # 没有 pid 文件：无法判断持有者是否活着，保守起见当作有人在用。
      return 2
    fi
    if holder_is_ancestor "$owner"; then
      # 重入：锁由本进程链上的祖先持有，直接放行，不取锁也不释放锁。
      echo "重入放行：${LOCK_NAME} 锁已由本进程链持有（pid $owner），不重复取锁。"
      exec "$@"
    fi
    if holder_alive "$owner"; then
      return 1
    fi

    # 陈旧锁：持锁进程已经不在了（被 SIGKILL、机器断电或强杀）。
    # 不清理的话，这把锁会永久阻塞之后所有的构建与部署。
    echo "发现陈旧锁：持锁进程 pid $owner 已不存在（锁：$LOCK_DIR），自动清理后继续取锁。"
    rm -f "$LOCK_DIR/pid" 2>/dev/null
    rmdir "$LOCK_DIR" 2>/dev/null
  done
  return 2
}

acquire_lock "$@"
lock_status=$?

if [ "$lock_status" -eq 1 ]; then
  owner="$(lock_owner | tr -d '[:space:]')"
  echo "跳过本轮：已有 ${LOCK_NAME} 在进行（锁：$LOCK_DIR，持有进程 pid $owner，仍在运行）。"
  echo "  原因：同一个仓库里 next build 与 opennext build 必须串行，否则会互相清理 .next。"
  echo "  等持锁进程结束后重跑；如确认它已死但这里没识别出来，手工清理：rm -rf $LOCK_DIR"
  exit 75
fi

if [ "$lock_status" -eq 2 ]; then
  echo "跳过本轮：已有 ${LOCK_NAME} 在进行（锁：$LOCK_DIR，持有进程未知）。"
  echo "  原因：同一个仓库里 next build 与 opennext build 必须串行，否则会互相清理 .next。"
  echo "  如确认无进程在跑，手工清理：rm -rf $LOCK_DIR"
  exit 75
fi

trap release_lock EXIT INT TERM

"$@"
status=$?

exit $status
