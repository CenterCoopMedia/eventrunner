#!/usr/bin/env bash
# CI's "E2E bundle" job: seeds fresh emulators and builds the bundle every e2e
# shard serves (e2e/bundle.mjs) into E2E_BUNDLE_DIR. The job and the shards
# pin the same emulator ports, because the bundle has them built in. A local
# run does not need this: its global setup builds its own bundle.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

source scripts/dev/e2e-lock.sh
e2e_lock_checkout "$PWD" build-e2e-bundle.sh

: "${E2E_BUNDLE_DIR:?Set E2E_BUNDLE_DIR to the directory the bundle goes in.}"
mkdir -p e2e/.tmp
export E2E_MAIL_FILE="$PWD/e2e/.tmp/bundle-mail.jsonl"
: > "$E2E_MAIL_FILE"
source scripts/dev/e2e-env.sh
e2e_emulators "node e2e/build-bundle.mjs"
