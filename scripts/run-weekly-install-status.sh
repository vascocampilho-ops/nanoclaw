#!/usr/bin/env bash
# Weekly install-status snapshot — Sunday 09:30, after the memory + preference
# digests fire. Writes the markdown report to vault/Nando/install-status-YYYY-MM-DD.md
# so it's git-tracked and Vasco can scroll back over weeks to see drift.
set -euo pipefail

SCRIPT="/home/claude-agent/nanoclaw/groups/telegram_main/scripts/install_status.py"
VAULT_TARGET_DIR="/home/claude-agent/vault/Nando"
DATE=$(date +%Y-%m-%d)
TARGET="$VAULT_TARGET_DIR/install-status-$DATE.md"

if [[ ! -f "$SCRIPT" ]]; then
  echo "weekly-install-status: script not found at $SCRIPT" >&2
  exit 0
fi
if [[ ! -d "$VAULT_TARGET_DIR" ]]; then
  echo "weekly-install-status: vault Nando dir missing at $VAULT_TARGET_DIR" >&2
  exit 0
fi

python3 "$SCRIPT" --format markdown > "$TARGET"

# Best-effort: commit + push the new snapshot. Skip silently if no remote.
cd /home/claude-agent/vault
git add "Nando/install-status-$DATE.md" 2>/dev/null || true
git commit -m "install-status: weekly snapshot $DATE" 2>/dev/null || true
git push 2>/dev/null || true

echo "weekly-install-status: wrote $TARGET"
