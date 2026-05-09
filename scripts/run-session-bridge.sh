#!/usr/bin/env bash
# Session bridge: copy Nando's session captures from
# groups/telegram_main/ops/sessions/ into vault/Sessions/ and inject a
# [[Sessions/...]]  wikilink into the matching daily note. Restored from
# v1 nightly-summary.sh (lines 203-254). Idempotent — safe to run hourly.
#
# Window: --mtime -7 catches the past week, both for first-run backfill
# and for nightly use. Existing-file check (cmp -s) and grep-qF on the
# wikilink prevent duplicates.
set -euo pipefail
cd "$(dirname "$0")/.."

VAULT="${VAULT:-$HOME/vault}"
SESSIONS_DIR="$VAULT/Sessions"
DAILY_NOTES_DIR="$VAULT/Daily Notes"
SOURCE_DIR="groups/telegram_main/ops/sessions"

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }

if [ ! -d "$SOURCE_DIR" ]; then
    echo "[$(ts)] session-bridge: $SOURCE_DIR missing, skipping"
    exit 0
fi

mkdir -p "$SESSIONS_DIR"

copied=0
linked=0
skipped=0

while IFS= read -r -d '' src; do
    name="$(basename "$src")"

    # Filename must start with YYYY-MM-DD-
    if ! [[ "$name" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})- ]]; then
        skipped=$((skipped + 1))
        continue
    fi
    file_date="${BASH_REMATCH[1]}"

    dest="$SESSIONS_DIR/$name"
    if [ ! -f "$dest" ] || ! cmp -s "$src" "$dest"; then
        cp "$src" "$dest"
        copied=$((copied + 1))
    fi

    daily_note="$DAILY_NOTES_DIR/${file_date}.md"
    [ -f "$daily_note" ] || continue

    link="[[Sessions/${name%.md}]]"
    if grep -qF "$link" "$daily_note"; then
        continue
    fi

    if grep -q "^## Sessions" "$daily_note"; then
        sed -i "/^## Sessions/a - $link" "$daily_note"
    else
        printf '\n---\n\n## Sessions\n- %s\n' "$link" >> "$daily_note"
    fi
    linked=$((linked + 1))
done < <(find "$SOURCE_DIR" -maxdepth 1 -type f -name '*.md' -mtime -7 -print0)

echo "[$(ts)] session-bridge: copied=$copied linked=$linked skipped=$skipped"
