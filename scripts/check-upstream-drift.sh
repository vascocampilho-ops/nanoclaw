#!/bin/bash
# Upstream-drift alert. Reports commits behind upstream/main via Telegram.
# Designed to run daily from cron with a threshold gate — silent on quiet
# days, alerts on release-day bursts.
#
# Cron (suggested): every day at 09:00
#   0 9 * * *   /home/claude-agent/nanoclaw/scripts/check-upstream-drift.sh
#
# Threshold gate: alert only when EITHER drift >= MIN_COMMITS (default 3)
# OR oldest unmerged commit is >= MIN_DAYS old (default 3). Override via
# .env: DRIFT_MIN_COMMITS=N, DRIFT_MIN_DAYS=N.
#
# Sends directly via Telegram bot API rather than going through the agent —
# the alert is purely informational and shouldn't burn a container spawn.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NANOCLAW_DIR="$(dirname "$SCRIPT_DIR")"
LOG_FILE="$NANOCLAW_DIR/logs/upstream-drift.log"

log() { echo "[$(date -Is)] $*" >> "$LOG_FILE"; }

mkdir -p "$NANOCLAW_DIR/logs"

cd "$NANOCLAW_DIR"

if [ -f "$NANOCLAW_DIR/.env" ]; then
  set -a; source "$NANOCLAW_DIR/.env"; set +a
fi

if [ -z "${TELEGRAM_BOT_TOKEN:-}" ] || [ -z "${TELEGRAM_CHAT_JID:-}" ]; then
  log "ERROR: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_JID missing from .env"
  exit 1
fi

CHAT_ID="${TELEGRAM_CHAT_JID#telegram:}"

git fetch upstream --quiet --prune 2>>"$LOG_FILE" || {
  log "ERROR: git fetch upstream failed"
  exit 1
}

UPSTREAM_BRANCH=$(git branch -r --list 'upstream/main' >/dev/null 2>&1 && echo main || echo master)
BASE=$(git merge-base HEAD "upstream/$UPSTREAM_BRANCH")
BEHIND=$(git rev-list --count "$BASE..upstream/$UPSTREAM_BRANCH")
AHEAD=$(git rev-list --count "$BASE..HEAD")

log "drift check: behind=$BEHIND ahead=$AHEAD upstream=$UPSTREAM_BRANCH"

if [ "$BEHIND" -eq 0 ]; then
  log "in sync — no alert"
  exit 0
fi

MIN_COMMITS="${DRIFT_MIN_COMMITS:-3}"
MIN_DAYS="${DRIFT_MIN_DAYS:-3}"

OLDEST_TS=$(git log --reverse --pretty=format:'%at' "$BASE..upstream/$UPSTREAM_BRANCH" | head -1)
NOW_TS=$(date +%s)
AGE_DAYS=$(( (NOW_TS - OLDEST_TS) / 86400 ))

if [ "$BEHIND" -lt "$MIN_COMMITS" ] && [ "$AGE_DAYS" -lt "$MIN_DAYS" ]; then
  log "below threshold (behind=$BEHIND<$MIN_COMMITS, age=${AGE_DAYS}d<${MIN_DAYS}d) — no alert"
  exit 0
fi

# Categorise commits by conventional-commit prefix. Anything that doesn't
# match falls into "other". Counts only — the full commit list is too
# noisy for a Telegram alert.
COMMITS=$(git log --pretty=format:'%s' "$BASE..upstream/$UPSTREAM_BRANCH")
count_type() { echo "$COMMITS" | grep -ciE "^${1}(\(|:|!)" || true; }

FEAT=$(count_type 'feat')
FIX=$(count_type 'fix')
REFACTOR=$(count_type 'refactor')
PERF=$(count_type 'perf')
DOCS=$(count_type 'docs')
CHORE=$(count_type 'chore')
TEST=$(count_type 'test')
BREAKING=$(echo "$COMMITS" | grep -ciE '^[a-z]+(\(.+\))?!:|BREAKING' || true)

# Latest version tag on upstream
UPSTREAM_VER=$(git describe --tags --abbrev=0 "upstream/$UPSTREAM_BRANCH" 2>/dev/null || echo "(no tag)")
LOCAL_VER=$(git describe --tags --abbrev=0 HEAD 2>/dev/null || echo "(no tag)")

# Compose the message. Plain text — Telegram parse_mode HTML for emphasis.
MESSAGE=$(cat <<EOF
<b>NanoClaw upstream drift</b>

You are <b>$BEHIND commits</b> behind upstream/$UPSTREAM_BRANCH (and $AHEAD ahead with fork customisations).

Local: <code>$LOCAL_VER</code>
Upstream: <code>$UPSTREAM_VER</code>

Breakdown:
• feat: $FEAT
• fix: $FIX
• refactor: $REFACTOR
• perf: $PERF
• docs: $DOCS
• chore: $CHORE
• test: $TEST
EOF
)

if [ "$BREAKING" -gt 0 ]; then
  MESSAGE="$MESSAGE
⚠️ <b>$BREAKING marked breaking</b> — review before merging."
fi

MESSAGE="$MESSAGE

Run <code>/update-nanoclaw</code> to merge incrementally, or <code>/migrate-nanoclaw</code> if the gap feels too big."

# Send via Telegram bot API
HTTP_CODE=$(curl -s -o /tmp/upstream-drift-resp.txt -w "%{http_code}" \
  -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
  --data-urlencode "chat_id=${CHAT_ID}" \
  --data-urlencode "text=${MESSAGE}" \
  --data-urlencode "parse_mode=HTML" \
  --data-urlencode "disable_web_page_preview=true")

if [ "$HTTP_CODE" -eq 200 ]; then
  log "alert sent: $BEHIND behind ($FEAT feat, $FIX fix, $REFACTOR refactor, $BREAKING breaking)"
else
  log "ERROR: Telegram API returned HTTP $HTTP_CODE — $(cat /tmp/upstream-drift-resp.txt)"
  rm -f /tmp/upstream-drift-resp.txt
  exit 1
fi

rm -f /tmp/upstream-drift-resp.txt
