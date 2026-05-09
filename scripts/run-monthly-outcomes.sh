#!/bin/bash
# Monthly outcomes ritual ping — Telegram prompt on the 1st of each month.
# Schedule: 1st 09:00 Lux  (0 9 1 * *)
# Script self-exits if not the 1st (safe to leave on a daily-run cron line).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NANOCLAW_DIR="$(dirname "$SCRIPT_DIR")"

if [ -f "$NANOCLAW_DIR/.env" ]; then
  set -a
  source "$NANOCLAW_DIR/.env"
  set +a
fi

if [ -z "${TELEGRAM_CHAT_JID:-}" ]; then
  echo "Error: TELEGRAM_CHAT_JID not set in $NANOCLAW_DIR/.env" >&2
  exit 1
fi

python3 "$SCRIPT_DIR/monthly-outcomes-trigger.py" "$TELEGRAM_CHAT_JID"
