#!/usr/bin/env bash
# Weekly stub promotion sweep — Sunday 11:00, after weekly perspectives.
#
# Default mode is DRY-RUN — just reports candidates. Edit + add --apply to
# actually rewrite frontmatter (removes stub tag + adds promoted_at).
set -euo pipefail

SCRIPT="/home/claude-agent/nanoclaw/groups/telegram_main/scripts/stub_promote.py"
VAULT_ROOT="/home/claude-agent/vault"

if [[ ! -d "$VAULT_ROOT" ]]; then
  echo "stub-promote: vault not found at $VAULT_ROOT" >&2
  exit 0
fi

NANOCLAW_VAULT_ROOT="$VAULT_ROOT" python3 "$SCRIPT" --vault-root "$VAULT_ROOT" --format text
