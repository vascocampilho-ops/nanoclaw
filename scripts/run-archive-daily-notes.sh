#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec flock -n /tmp/vault-archive.lock \
    python3 scripts/archive-daily-notes.py \
        --vault "$HOME/vault" \
        2>&1
