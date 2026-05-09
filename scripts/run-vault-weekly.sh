#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec flock -n /tmp/vault-weekly.lock \
    python3 scripts/vault-weekly.py \
        --vault "$HOME/vault" \
        --socket "$(pwd)/data/cli.sock" \
        2>&1
