#!/bin/bash
# Plano Dia 20 alert — runs on the 20th of each month at 08:00
# Cron: 0 8 20 * * /home/claude-agent/nanoclaw/scripts/run-dia20-alert.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NANOCLAW_DIR="$(dirname "$SCRIPT_DIR")"

if [ -f "$NANOCLAW_DIR/.env" ]; then
  set -a; source "$NANOCLAW_DIR/.env"; set +a
fi

if [ -z "${FINANCE_CHAT_JID:-}" ]; then
  echo "Error: FINANCE_CHAT_JID not set in .env" >&2; exit 1
fi

BUDGET=$(curl -sf http://127.0.0.1:3002/api/budget/current) || {
  echo "Error: finance tracker not responding" >&2; exit 1
}

parse_field() {
  local result
  result=$(echo "$BUDGET" | python3 -c "import json,sys; d=json.load(sys.stdin); print($1)")
  if [ $? -ne 0 ] || [ -z "$result" ]; then
    echo "Error: failed to extract $1 from: $BUDGET" >&2
    exit 1
  fi
  echo "$result"
}

MONTH=$(parse_field "d['month_year']")
RC=$(parse_field "d['allocations']['revolut_conjunta']")
RS=$(parse_field "d['allocations']['revolut_savings']")
PV=$(parse_field "d['allocations']['personal_vasco']")
PI=$(parse_field "d['allocations']['personal_irina']")

MESSAGE="*Plano Dia 20 — ${MONTH}*
Transfers to do:
• Revolut Conjunta: €${RC}
• Revolut Savings: €${RS}
• Personal Vasco: €${PV}
• Personal Irina: €${PI}

Open dashboard to confirm: http://127.0.0.1:3002/budget?month=${MONTH}"

python3 "$SCRIPT_DIR/lib/send_cli_message.py" telegram "$FINANCE_CHAT_JID" "" "$MESSAGE"
echo "Sent dia20 alert"
