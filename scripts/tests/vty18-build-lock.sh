#!/usr/bin/env bash
# 并发构建防护自测（VTY-18 收尾）。
#
# 复现 2026-12-09 两次故障的根因：同一个仓库里两轮构建并发，互相清理 .next，
# 命中 .next/required-server-files.json 的 ENOENT 或 EISDIR，而 next build
# 本身其实成功。
#
# 覆盖四条路径：
#   1. 锁被别的进程持有时，本轮被拦下（退出码 75），不进入构建命令，
#      并且不会误删持有者的锁；
#   2. 锁释放后，构建能正常跑起来，跑完锁也释放；
#   3. 两轮并发时，只有一轮真正进入构建；
#   4. 锁被本进程链上的祖先持有时，重入放行，不自锁。
#
# 用法：bash scripts/tests/vty18-build-lock.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
# 自测必须用自己的锁目录。原版直接清 /tmp 里的 build 锁，会把正在进行的
# 真实构建的锁删掉，导致两轮构建并发、.next 互删（2026-12-09 13:38 命中过）。
LOCK_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/vty18-build-lock-test.XXXXXX")"
export DAILY_TECH_LOCK_ROOT="$LOCK_ROOT"
BUILD_LOCK="$LOCK_ROOT/daily-tech-archive-build.lock"
cleanup() { rm -rf "$LOCK_ROOT" 2>/dev/null || true; }
trap cleanup EXIT

cd "$REPO_DIR"

pass=0
fail=0
check() {
  if [ "$2" = "$3" ]; then
    echo "PASS	$1"
    pass=$((pass + 1))
  else
    echo "FAIL	$1	期望 $3，实际 $2"
    fail=$((fail + 1))
  fi
}

# 捕获命令的输出与真实退出码。
# 用 `out=$(cmd) && status=0 || status=$?` 这个写法，而不是直接写
# `out=$(cmd); status=$?`：后者的 $? 取的是整条赋值语句的退出码，
# 在 bash 里虽然恰好也是命令替换的退出码，但一旦赋值出现在 local、
# 条件判断或管道里就会被覆盖，取到的就不是被测命令的退出码了。
# 下面的写法不依赖这个细节，被测命令的退出码一定拿得到。
run_capture() {
  out="$("$@" 2>&1)" && status=0 || status=$?
}

echo "===== 构建锁并发防护自测 ====="

# 清掉可能残留的锁
rm -f "$BUILD_LOCK/pid" 2>/dev/null
rmdir "$BUILD_LOCK" 2>/dev/null

# 1. 锁被别的进程持有时，本轮被拦下
#    持锁者用真正的 deploy-lock.sh 起，锁里的 pid 是那个进程（与本脚本是兄弟
#    关系，不是祖先），因此实现会按「别人的锁」处理并拦下本轮。
bash scripts/deploy-lock.sh build sleep 30 &
holder=$!
# 等持锁进程真正拿到锁
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -d "$BUILD_LOCK" ] && break
  sleep 0.2
done

run_capture bash scripts/deploy-lock.sh build echo SHOULD_NOT_RUN
check "锁被别的进程持有时构建被拦住（退出码 75）" "$status" "75"
check "被拦时不进入构建命令" "$(printf '%s' "$out" | grep -c SHOULD_NOT_RUN)" "0"
check "被拦时打印了原因" "$(printf '%s' "$out" | grep -c '跳过' | awk '{print ($1>=1)?1:0}')" "1"
check "被拦时打印了锁路径" \
  "$(printf '%s' "$out" | grep -c 'daily-tech-archive-build.lock' | awk '{print ($1>=1)?1:0}')" "1"
check "被拦时打印了持有者 pid" \
  "$(printf '%s' "$out" | grep -c "$holder" | awk '{print ($1>=1)?1:0}')" "1"
check "被拦时不误删持有者的锁目录" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "1"
check "被拦时不误删持有者的 pid 文件" "$([ -f "$BUILD_LOCK/pid" ] && echo 1 || echo 0)" "1"

# 持锁者退出后，锁应被它自己释放
kill "$holder" 2>/dev/null
wait "$holder" 2>/dev/null
sleep 0.5
check "持锁进程结束后锁被释放" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "0"

# 2. 锁释放后，构建能正常跑起来
run_capture bash scripts/deploy-lock.sh build echo BUILD_RAN
check "锁释放后构建正常执行（退出码 0）" "$status" "0"
check "锁释放后确实执行了构建命令" "$(printf '%s' "$out" | grep -c BUILD_RAN)" "1"
check "执行完锁已释放" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "0"

# 3. 两轮并发：只有一轮进入构建
rm -f /tmp/vty18-lock-run-a.txt /tmp/vty18-lock-run-b.txt 2>/dev/null
bash scripts/deploy-lock.sh build sh -c 'echo ran > /tmp/vty18-lock-run-a.txt; sleep 2' &
pid_a=$!
sleep 0.5
run_capture bash scripts/deploy-lock.sh build sh -c 'echo ran > /tmp/vty18-lock-run-b.txt; sleep 2'
status_b=$status
wait "$pid_a"
status_a=$?
check "并发时第二轮被拦住（退出码 75）" "$status_b" "75"
check "并发时第二轮没有进入构建命令" \
  "$([ -f /tmp/vty18-lock-run-b.txt ] && echo 1 || echo 0)" "0"
check "并发时第一轮正常完成（退出码 0）" "$status_a" "0"
check "并发时只有一轮真正执行了命令" \
  "$([ -f /tmp/vty18-lock-run-a.txt ] && [ ! -f /tmp/vty18-lock-run-b.txt ] && echo 1 || echo 0)" "1"
check "并发结束后锁已释放" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "0"

# 4. 锁被本进程链上的祖先持有时，重入放行，不自锁
#    持锁者是本脚本自己（祖先）。实现上重入可以有两种判据：按祖先 pid 判，
#    或用 DAILY_TECH_LOCK_HELD 环境变量传递。两种都满足，所以这里两种都给上，
#    断言只针对行为（命令被执行、祖先的锁不被释放），不绑死实现细节。
mkdir -p "$BUILD_LOCK"
echo "$$" > "$BUILD_LOCK/pid"
export DAILY_TECH_LOCK_HELD="build"
run_capture bash scripts/deploy-lock.sh build echo REENTRANT_OK
unset DAILY_TECH_LOCK_HELD
check "祖先持锁时重入放行（退出码 0）" "$status" "0"
check "重入时确实执行了命令" "$(printf '%s' "$out" | grep -c REENTRANT_OK)" "1"
check "重入时打印了放行说明" "$(printf '%s' "$out" | grep -c '放行' | awk '{print ($1>=1)?1:0}')" "1"
check "重入时不释放祖先持有的锁" "$([ -f "$BUILD_LOCK/pid" ] && echo 1 || echo 0)" "1"
rm -f "$BUILD_LOCK/pid" 2>/dev/null
rmdir "$BUILD_LOCK" 2>/dev/null

# 5. 陈旧锁：持锁进程已死时，自动清理并接管，构建能正常执行
#    持锁 pid 写一个确定不存在的进程号，模拟 SIGKILL / 断电后遗留的锁目录。
#    这种锁不清理的话，会永久阻塞之后所有的构建与部署。
stale_pid=999999
while ps -p "$stale_pid" >/dev/null 2>&1; do
  stale_pid=$((stale_pid + 1))
done
mkdir -p "$BUILD_LOCK"
echo "$stale_pid" > "$BUILD_LOCK/pid"
run_capture bash scripts/deploy-lock.sh build echo STALE_TAKEOVER
check "陈旧锁被自动接管（退出码 0）" "$status" "0"
check "陈旧锁被接管时确实执行了构建命令" "$(printf '%s' "$out" | grep -c STALE_TAKEOVER)" "1"
check "陈旧锁被接管时打印了说明" \
  "$(printf '%s' "$out" | grep -c '陈旧锁' | awk '{print ($1>=1)?1:0}')" "1"
check "陈旧锁被接管后锁已释放" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "0"

# 6. 持锁进程还活着时仍然要拦住，且提示语与陈旧锁可区分
bash scripts/deploy-lock.sh build sleep 30 &
holder2=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -d "$BUILD_LOCK" ] && break
  sleep 0.2
done
run_capture bash scripts/deploy-lock.sh build echo SHOULD_NOT_RUN
check "持锁进程活着时仍然被拦住（退出码 75）" "$status" "75"
check "活着持锁的提示语与陈旧锁可区分" \
  "$(printf '%s' "$out" | grep -c '仍在运行' | awk '{print ($1>=1)?1:0}')" "1"
kill "$holder2" 2>/dev/null
wait "$holder2" 2>/dev/null
sleep 0.3

rm -f /tmp/vty18-lock-run-a.txt /tmp/vty18-lock-run-b.txt 2>/dev/null

echo
echo "失败 $fail 项"
[ "$fail" -eq 0 ] || exit 1
exit 0
