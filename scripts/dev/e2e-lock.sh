# Sourced by every e2e entry point (scripts/dev/run-e2e.sh,
# tasks/director/capture.sh). One e2e run per checkout: two runs in one
# checkout would share e2e/.tmp (mail file and log), test-results, the
# generated test fixtures and the Vite cache. A second run on this machine
# goes in another checkout with its own E2E_PORT_SLOT
# (scripts/dev/e2e-ports.cjs).
#
# flock holds the lock on an open file, so the kernel drops it when the last
# process holding fd 9 ends. There is no stale lock to take over. The
# emulators inherit fd 9, so an emulator left running after its run keeps
# the checkout locked until it is stopped.
#
#   e2e_lock_checkout <checkout dir> <caller name>
e2e_lock_checkout() {
  local lock="$1/e2e/.tmp/checkout.lock"
  if ! command -v flock >/dev/null; then
    echo "$2: flock is required to run e2e (Linux: util-linux; macOS: brew install flock)." >&2
    exit 1
  fi
  mkdir -p "$1/e2e/.tmp"
  exec 9>"$lock"
  if ! flock -n 9; then
    echo "$2: an e2e run is already using $1. Run it from another checkout with its own E2E_PORT_SLOT. To see what holds it: lsof $lock" >&2
    exit 1
  fi
}
