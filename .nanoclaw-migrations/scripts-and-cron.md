# Scripts and Cron

60 files in `scripts/`. Most are user-authored automation tools that wire to the host crontab and inject messages into nanoclaw via the CLI socket. Almost no upstream conflict (separate from `src/` and `container/`).

## How to apply (the easy path)

Most of `scripts/` can be copied wholesale:

```bash
cp -R "$PROJECT_ROOT/scripts/" "$WORKTREE/scripts/"
```

The 9 cron entries below need to be reinstalled in the host crontab — `crontab -e` and add them (or use `scripts/cron-wire.sh` if present in main tree).

## Live cron jobs (per CLAUDE.md — "Live Systems")

These run on host crontab and write JSON messages to `data/ipc/telegram_main/messages/`. nanoclaw picks them up and delivers via Telegram. **Do not break the IPC path format.**

```cron
# Portfolio allocators (21st of each month)
0 8 21 * *   /home/claude-agent/nanoclaw/scripts/run-eur-rotation.sh
5 8 21 * *   /home/claude-agent/nanoclaw/scripts/run-pension-allocation.sh
```

Files:
- `scripts/eur-rotation.py` — EUR/USD adaptive 3-regime TC momentum rotation
- `scripts/pension-allocation.py` — Pension asset allocation rebalance
- `scripts/lib/market_data.py` — Yahoo Finance data downloader
- `scripts/lib/tc_momentum.py` — TC momentum scoring
- `scripts/lib/live_config.py` — Config overlay (JSON + env fallback)

These are production scripts; backtested strategy ratios should not be modified casually.

## Vault automation suite (cron-driven)

```cron
# Daily note lifecycle
0 6 * * *    /home/claude-agent/nanoclaw/scripts/run-bootstrap-daily-note.sh
30 22 * * * /home/claude-agent/nanoclaw/scripts/run-archive-daily-notes.sh

# Vault scan / nightly / weekly
3 1 * * *    /home/claude-agent/nanoclaw/scripts/run-vault-scan.sh
15 3 * * *   /home/claude-agent/nanoclaw/scripts/run-vault-nightly.sh
0 4 * * 0    /home/claude-agent/nanoclaw/scripts/run-vault-weekly.sh

# Dream cycle (semantic memory consolidation)
30 3 * * *   /home/claude-agent/nanoclaw/scripts/run-dream-cycle.sh

# Digests (Sundays)
0 9 * * 0    /home/claude-agent/nanoclaw/scripts/run-memory-digest.sh
5 9 * * 0    /home/claude-agent/nanoclaw/scripts/run-preference-digest.sh
```

Files (Python orchestrators):
- `scripts/vault-scan.py`, `scripts/vault-nightly.py`, `scripts/vault-weekly.py`
- `scripts/lib/vault_scan_state.py` — persistent ledger at `data/vault-scan-state.json`
- `scripts/dream-cycle.py` — salience scoring + skill failure detection. Writes its output to `ops/dream-cycles/` (was `vault/Dream Cycles/` in an earlier iteration; moved out of the vault because it's agent telemetry, not knowledge). Path resolution uses `os.getcwd()`, no parent traversal — script must be run from the nanoclaw root.
- `scripts/memory-digest.py`, `scripts/preference-digest.py`
- `scripts/bootstrap-daily-note.py`, `scripts/archive-daily-notes.py`
- `scripts/monthly-outcomes-trigger.py`, `scripts/monthly-vault-trigger.py`
- `scripts/newsdata-pull.js`, `scripts/esm-rss-pull.js`

**Companion directory:** `ops/dream-cycles/` is a new git-tracked directory created by commit `2e402f6`. It contains historical dream-cycle digests (one or two `.md` files per day per messaging group, ~31 files at time of guide patching) plus a `README.md` documenting the layout. Copy the directory wholesale into the worktree:

```bash
cp -R "$PROJECT_ROOT/ops" "$WORKTREE/ops"
```

The directory is the destination of the path change in `scripts/dream-cycle.py` and `scripts/check-vault-pipeline-health.sh` — copying `scripts/` wholesale already picks up those edits, but the destination directory itself must also be present so the first dream-cycle run on the new install has somewhere to write. Without it, `subprocess.run(['git', 'add', 'ops/dream-cycles/', ...])` in `dream-cycle.py` will silently fail.

Tests: `scripts/tests/` — pytest suite with `conftest.py` shared fixtures. Run with:
```bash
cd scripts && python -m pytest tests/
```

## One-time setup scripts

After scripts are copied and nanoclaw is built:
```bash
# Bootstrap preference ledger (creates empty structure for the main agent group)
pnpm exec tsx scripts/seed-preference-ledger.ts

# Wire CLI channel for vault cron (creates cli:vault-cron bot user, wires to Vault Nightly Processor agent group)
pnpm exec tsx scripts/wire-vault-cron.ts
```

Both are idempotent. `wire-vault-cron.ts` also deletes orphan agent groups `vault` and `vault_haiku` if present.

## Admin CLIs (chris, claw)

User-facing command-line tools.

- `scripts/chris` — shell wrapper around `pnpm run --silent chat -- <msg>`. Talks to vault advisor.
- `scripts/claw` — full Python CLI. Resolves group names to JIDs from `data/v2.db`, supports `-g <group>`, `-j <jid>`, `-s <session-id>`, `--pipe`, `--list-groups`, auto-detects docker/container runtime.

```bash
chmod +x scripts/chris scripts/claw
# Optional symlink:
ln -s "$PROJECT_ROOT/scripts/claw" /usr/local/bin/claw
ln -s "$PROJECT_ROOT/scripts/chris" /usr/local/bin/chris
```

## Container-image rebuild helpers

- `scripts/rebuild-per-group-images.sh` — daily rebuild of per-group container images on `:latest` update. Useful when the base image changes and per-group customizations need rebuilding.

```cron
# Optional: nightly rebuild (offsets the live cron jobs)
30 4 * * *   /home/claude-agent/nanoclaw/scripts/rebuild-per-group-images.sh
```

## Optional / situational scripts

These may be present but aren't strictly required for core functionality:
- `run-medical-reminder.sh` — medical reminder trigger
- `run-experience-decay.sh` — experience/skill decay recalc
- `run-session-bridge.sh` — session cross-group bridge
- `run-stub-promote.sh` — promote stub notes to full notes
- `run-weekly-install-status.sh` — OS package version snapshot
- `run-dia20-alert.sh` — DIA20 index alert

Inspect each script's docstring before adding to crontab.

## Setup register customization

`setup/register.ts` was modified for v2 schema field renames:
```diff
- trigger_rules: triggerRules,
- response_scope: 'all',
+ engage_mode: 'pattern',
+ engage_pattern: parsed.trigger || '.',
+ sender_scope: 'all',
+ ignored_message_policy: 'drop',
```

This is required for fresh setup to work. Verify this is present in the worktree's `setup/register.ts` after copying. Upstream may have already absorbed this change — diff before applying.

## Verification

```bash
# Confirm scripts copied
ls "$WORKTREE/scripts/" | wc -l   # expect ~60

# Run script tests
cd "$WORKTREE" && python -m pytest scripts/tests/

# Confirm cron jobs are installed (after editing crontab):
crontab -l | grep nanoclaw
```
