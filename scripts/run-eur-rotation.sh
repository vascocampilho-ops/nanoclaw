#!/bin/bash
# Run EUR TC Hybrid Rotation and send output to Telegram via NanoClaw CLI socket.
# Schedule: 21st of each month (0 8 21 * *)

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

OUTPUT=$(python3 "$SCRIPT_DIR/eur-rotation.py" "$@" 2>&1)

if [ $? -ne 0 ] || [ -z "$OUTPUT" ]; then
  echo "Error: eur-rotation.py failed or produced no output" >&2
  echo "$OUTPUT" >&2
  exit 1
fi

python3 "$SCRIPT_DIR/lib/send_cli_message.py" telegram "$TELEGRAM_CHAT_JID" "" "$OUTPUT"
echo "Sent EUR rotation output"
