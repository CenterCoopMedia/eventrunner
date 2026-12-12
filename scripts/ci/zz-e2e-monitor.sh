#!/usr/bin/env bash
# Diagnostic for #1436 (E2E shard 3 runner shutdown on firebase-tools 15.39.0).
# Dropped before merge.
LOG="$PWD/e2e/.tmp/emulator.log"
while true; do
  echo "== e2e-monitor $(date -u +%H:%M:%S)"
  free -m | sed -n 2,3p
  ps -eo pid,ppid,rss,etime,args --sort=-rss | head -9 | cut -c1-220
  echo "functions workers: $(pgrep -fc functionsEmulatorRuntime || true) node: $(pgrep -c node || true) java: $(pgrep -c java || true) chrome: $(pgrep -c chrome || true)"
  grep -h -E '^(oom|oom_kill) ' /sys/fs/cgroup/memory.events 2>/dev/null | tr '\n' ' '; echo
  [ -f "$LOG" ] && grep -E '✓|✘|›' "$LOG" | tail -1 | cut -c1-200
  sleep 30
done
