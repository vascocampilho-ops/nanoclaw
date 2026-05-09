#!/bin/bash
# Send weekly preference digest to Telegram.
# Schedule: Sundays 09:05  (5 9 * * 0)
# Runs after memory digest (09:00) to keep them separate messages.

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

python3 "$SCRIPT_DIR/preference-digest.py" "$TELEGRAM_CHAT_JID"
