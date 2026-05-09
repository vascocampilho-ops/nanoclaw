#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec flock -n /tmp/vault-scan.lock \
    python3 scripts/vault-scan.py \
        --vault "$HOME/vault" \
        --socket "$(pwd)/data/cli.sock" \
        --state-db "$(pwd)/data/vault-scan-state.db" \
        2>&1
