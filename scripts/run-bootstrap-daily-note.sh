#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec flock -n /tmp/vault-bootstrap.lock \
    python3 scripts/bootstrap-daily-note.py \
        --vault "$HOME/vault" \
        2>&1
