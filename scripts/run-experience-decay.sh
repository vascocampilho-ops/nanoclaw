#!/usr/bin/env bash
# Monthly experience-decay sweep for telegram_main memory.
#
# Default mode is DRY-RUN — logs candidates without moving them. Vasco
# can review the log and re-run with `--apply` (or invoke the script
# directly inside the container) to actually archive.
#
# To switch this cron to apply mode, append --apply to the python3 call.
set -euo pipefail

SCRIPT="/home/claude-agent/nanoclaw/groups/telegram_main/scripts/experience_decay.py"
MEMORY_DIR="/home/claude-agent/nanoclaw/groups/telegram_main/memory"

if [[ ! -d "$MEMORY_DIR" ]]; then
  echo "experience-decay: memory dir not found at $MEMORY_DIR" >&2
  exit 0
fi

NANOCLAW_MEMORY_DIR="$MEMORY_DIR" python3 "$SCRIPT" --memory-dir "$MEMORY_DIR" --format text
