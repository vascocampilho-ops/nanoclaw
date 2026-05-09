#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec flock -n /tmp/vault-nightly.lock \
    python3 scripts/vault-nightly.py \
        --vault "$HOME/vault" \
        --socket "$(pwd)/data/cli.sock" \
        2>&1
