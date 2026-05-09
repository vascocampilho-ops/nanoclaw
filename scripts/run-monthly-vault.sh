#!/bin/bash
# Monthly vault intelligence job — triggers on first Sunday of the month.
# Schedule: Sundays 10:00  (0 10 * * 0)
# Script self-exits if not the first Sunday.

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

python3 "$SCRIPT_DIR/monthly-vault-trigger.py" "$TELEGRAM_CHAT_JID"
