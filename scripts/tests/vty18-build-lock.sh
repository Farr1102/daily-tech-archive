#!/usr/bin/env bash
# 并发构建防护自测（VTY-18 收尾）。
#
# 复现 2026-12-09 两次故障的根因：同一个仓库里两轮构建并发，互相清理 .next，
# 命中 .next/required-server-files.json 的 ENOENT 或 EISDIR，而 next build
# 本身其实成功。
#
# 本脚本验证三件事：
#   1. 锁存在时，另一轮构建被拦住（退出码 75），不进入构建；
#   2. 锁释放后，构建能正常跑起来；
#   3. 两轮并发时，只有一轮真正进入构建，另一轮被拦下。
#
# 用法：bash scripts/tests/vty18-build-lock.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
LOCK_ROOT="${DAILY_TECH_LOCK_ROOT:-/tmp}"
BUILD_LOCK="$LOCK_ROOT/daily-tech-archive-build.lock"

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

echo "===== 构建锁并发防护自测 ====="

# 先清掉可能残留的锁
rm -f "$BUILD_LOCK/pid" 2>/dev/null
rmdir "$BUILD_LOCK" 2>/dev/null

# 1. 锁存在时，构建被拦住
mkdir -p "$BUILD_LOCK"
echo $$ > "$BUILD_LOCK/pid"
out="$(bash scripts/deploy-lock.sh build echo SHOULD_NOT_RUN 2>&1)"
status=$?
check "锁存在时构建被拦住（退出码 75）" "$status" "75"
check "锁存在时不进入构建命令" "$(printf '%s' "$out" | grep -c SHOULD_NOT_RUN)" "0"
check "跳过时打印了原因" "$(printf '%s' "$out" | grep -c '跳过本轮')" "1"
check "跳过时打印了锁路径" "$(printf '%s' "$out" | grep -c 'daily-tech-archive-build.lock' | awk '{print ($1>=1)?1:0}')" "1"

# 2. 释放锁后能正常执行
rm -f "$BUILD_LOCK/pid"
rmdir "$BUILD_LOCK"
out="$(bash scripts/deploy-lock.sh build echo BUILD_RAN 2>&1)"
status=$?
check "锁释放后构建正常执行（退出码 0）" "$status" "0"
check "锁释放后确实执行了构建命令" "$(printf '%s' "$out" | grep -c BUILD_RAN)" "1"
check "执行完锁已释放" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "0"

# 3. 两轮并发：只有一轮进入构建
rm -f /tmp/vty18-lock-run-*.txt 2>/dev/null
bash scripts/deploy-lock.sh build sh -c 'echo ran > /tmp/vty18-lock-run-a.txt; sleep 2' &
pid_a=$!
sleep 0.4
bash scripts/deploy-lock.sh build sh -c 'echo ran > /tmp/vty18-lock-run-b.txt; sleep 2' >/tmp/vty18-lock-run-b.log 2>&1
status_b=$?
wait $pid_a
status_a=$?
check "并发时第二轮被拦住（退出码 75）" "$status_b" "75"
check "并发时第一轮正常完成（退出码 0）" "$status_a" "0"
check "并发时只有一轮真正执行了命令" \
  "$([ -f /tmp/vty18-lock-run-a.txt ] && [ ! -f /tmp/vty18-lock-run-b.txt ] && echo 1 || echo 0)" "1"
check "并发结束后锁已释放" "$([ -d "$BUILD_LOCK" ] && echo 1 || echo 0)" "0"

rm -f /tmp/vty18-lock-run-*.txt /tmp/vty18-lock-run-b.log 2>/dev/null

echo
echo "失败 $fail 项"
[ "$fail" -eq 0 ] || exit 1
exit 0
