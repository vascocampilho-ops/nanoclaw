#!/usr/bin/env bash
# Nightly dream cycle: consolidate per-group episodic memory into semantic
# patterns and flag failing skills. Restored from v1 nightly-summary.sh
# (lines 412-435). Vault output and memory file are picked up by the
# vault auto-sync (07:00+) and the nanoclaw agent's own memory loop.
set -euo pipefail
cd "$(dirname "$0")/.."

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }

exec 9>/tmp/dream-cycle.lock
flock -n 9 || { echo "[$(ts)] dream-cycle: lock held, skipping"; exit 0; }

echo "[$(ts)] dream-cycle: start"

for group_dir in groups/*/; do
    group_name="$(basename "$group_dir")"
    log_path="groups/$group_name/memory/episodic.jsonl"
    [ -f "$log_path" ] || continue

    if [ ! -s "$log_path" ]; then
        echo "[$(ts)] dream-cycle: $group_name has empty episodic log, skipping"
        continue
    fi

    echo "[$(ts)] dream-cycle: running for $group_name"
    python3 scripts/dream-cycle.py "$group_name" \
        || echo "[$(ts)] dream-cycle: $group_name failed (continuing)"
done

echo "[$(ts)] dream-cycle: done"
