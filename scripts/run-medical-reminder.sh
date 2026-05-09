#!/bin/bash
# Monday Henner reminder — sent to medical channel for both Vasco and Irina
# Cron: 0 9 * * 1 /home/claude-agent/nanoclaw/scripts/run-medical-reminder.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NANOCLAW_DIR="$(dirname "$SCRIPT_DIR")"

if [ -f "$NANOCLAW_DIR/.env" ]; then
  set -a; source "$NANOCLAW_DIR/.env"; set +a
fi

if [ -z "${MEDICAL_CHAT_JID:-}" ]; then
  echo "Error: MEDICAL_CHAT_JID not set in .env" >&2; exit 1
fi

PENDING=$(curl -sf http://127.0.0.1:3002/api/medical/pending) || {
  echo "Error: finance tracker not responding" >&2; exit 1
}

COUNT=$(echo "$PENDING" | python3 -c "import json,sys; print(len(json.load(sys.stdin)))") || {
  echo "Error: failed to parse pending expenses: $PENDING" >&2; exit 1
}
TOTAL=$(echo "$PENDING" | python3 -c "
import json, sys
items = json.load(sys.stdin)
print(f'{sum(i[\"amount\"] for i in items):.2f}' if items else '0.00')
") || { echo "Error: failed to compute total" >&2; exit 1; }

if [ "$COUNT" -eq 0 ]; then
  echo "No pending expenses — skipping reminder"
  exit 0
fi

MESSAGE="*Henner reminder* — ${COUNT} expense(s) pending submission (€${TOTAL} total).
Open the medical tracker to submit: http://127.0.0.1:3002/medical"

python3 "$SCRIPT_DIR/lib/send_cli_message.py" telegram "$MEDICAL_CHAT_JID" "" "$MESSAGE"
echo "Sent medical reminder"
