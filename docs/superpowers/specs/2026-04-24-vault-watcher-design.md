# Vault Watcher — v2 Rebuild (Minimal, Cron-Driven)

**Date:** 2026-04-24
**Status:** Design approved, pending implementation plan
**Scope:** Rebuild the v1 `src/vault-watcher.ts` (1212 lines) as a set of cron-driven Python scripts that inject messages into a single vault agent_group via the existing CLI socket.

## Background

The v1 vault-watcher was a long-running Node module that owned timers, scanned Obsidian vault files, and called native agents directly. In v2:

- Agents run in per-session Docker (or native) containers driven by the two-DB session model.
- The CLI socket (`data/cli.sock`) is the admin injection point for external senders — anything that can speak the one-line JSON protocol can route a message to any wired messaging_group.
- Commit `4eaea39` (2026-04-24) already ported the Python payload scripts (`dream-cycle.py`, `preference-digest.py`, `memory-digest.py`, `monthly-vault-trigger.py`, etc.), the shared helper `scripts/lib/send_cli_message.py`, and the `run-*.sh` cron wrappers.

What remains is the pieces that v1's Node module owned: daily-note bootstrap, daily-note archive, the `@Nando` / `/plan` / `/perspectives` scanner, and scheduled triggers for the nightly and weekly Sonnet pipelines.

## Decisions

| Decision | Choice | Rationale |
|---------|--------|-----------|
| Service shape | Cron-driven scripts, no long-running Node module | v1's Node service existed because v1 owned filesystem-IPC timers; v2's CLI socket + cron removes that need. Easier to debug. |
| Writeback of processed source lines | Agent-side (agent uses its Write/Edit tools) | Keeps host-side logic minimal. If writeback fails, next scan resubmits (idempotent). |
| Script language | Python in `scripts/` | Matches the ported cron family; reuses `scripts/lib/send_cli_message.py` directly. |
| Agent topology | One agent, Sonnet, handles everything | User has <10 `@Nando` jobs/day; cost split not worth added moving parts. |
| Kept agent_group | `ag-dd6c3e869f79` (Vault Nightly Processor, folder `telegram_vault`) | Sole vault agent. |
| Deleted agent_groups | `ag-c795846fbaf3` (Vault Assignments) and `ag-7b1075557b60` (Vault Haiku Extractor) | Collapsed into the single agent. Haiku Extractor was already deprecated in v1 commit `192a392`. |
| Messaging-group | One `cli / vault-cron / null` mg, wired with `session_mode='per-thread'` | Fresh session per trigger, matches v1 native-agent behavior. Triggers are distinguished by prompt content (`## NIGHTLY`, `## ASSIGNMENT`, `## WEEKLY`). |

## Architecture

```
                    ┌─────────────────── cron (user crontab) ───────────────────┐
                    │   03:00  archive-daily-notes.py                           │
                    │   03:05  bootstrap-daily-note.py                          │
                    │   03:15  vault-nightly.py                                 │
                    │   0 8-20 * * *  vault-scan.py (hourly work hours)         │
                    │   0 10 * * 0  vault-weekly.py                             │
                    └───────────────────────────┬───────────────────────────────┘
                                                │
                          scripts/lib/send_cli_message.py
                                                │
                                                ▼
                                    data/cli.sock (one-shot admin JSON)
                                                │
                                                ▼
                         messaging_group: cli / vault-cron / null
                   wired to: ag-dd6c3e869f79 (Vault Nightly Processor)
                   session_mode: per-thread
                                                │
                                                ▼
                  fresh session per unique thread_id; agent (Sonnet)
                  does vault work, writes output notes, rewrites source lines
```

## Components

### `scripts/archive-daily-notes.py`
Pure file op, no CLI socket. Moves `Daily Notes/*.md` whose date is older than 10 days to `Daily Notes/Archive/`. Mirrors v1's `archiveOldDailyNotes()`. Cron: `0 3 * * *`.

### `scripts/bootstrap-daily-note.py`
Pure file op. Ensures `Daily Notes/YYYY-MM-DD.md` exists for today. If missing, creates it from `Templates/Daily Note.md` (or a hardcoded skeleton if template is absent). Uses `O_CREAT | O_EXCL` to avoid races. Mirrors v1's `ensureDailyNoteExists()`. Cron: `5 3 * * *` (after archive).

### `scripts/vault-scan.py`
Walks `Daily Notes/` (excluding `Archive/`) and `Projects/`. For each line matching `@Nando …`, `/plan …`, or `/perspectives …` that is *not* already processed (absence of trailing `→ [[...]]`), submits one CLI-socket message with a unique `thread_id` of the form `assign-<file_stem>-<line_hash>` where `line_hash = sha256(original_line)[:8]`. Cron: `0 8-20 * * *`.

Dedup state lives in `data/vault-scan-state.db` with one row per `(file_path, line_hash)`: `{first_submitted_at, last_submitted_at, submit_count}`. Writeback success is detected by the *next scan* — if the line in the source file now contains `→ [[...]]`, the row is deleted. If `submit_count >= 3` and the oldest entry is within the last 24h, the scan skips that line and logs a warning.

Prompt shape for `@Nando`:
```
## ASSIGNMENT
source: <file_path>
line: <original_line>
full_note:
<file contents>

Do the work. Write output to vault/Nando/YYYY-MM-DD-<slug>.md.
Then rewrite the source line in <file_path> from
  "- [ ] @Nando ..."
to
  "- [x] @Nando ... → [[Nando/YYYY-MM-DD-<slug>]]"
```

### `scripts/vault-nightly.py`
Sends one prompt to the vault agent at 03:15: "Process yesterday's `Daily Notes/YYYY-MM-DD.md` for meetings, decisions, outcomes, sessions, preferences." Thread ID: `nightly-YYYY-MM-DD`. Cron: `15 3 * * *`.

### `scripts/vault-weekly.py`
Sunday morning. Sends the weekly intelligence roll-up prompt covering the prior 7 days. Thread ID: `weekly-YYYY-MM-DD`. Cron: `0 10 * * 0`.

### `scripts/run-vault-scan.sh`, `run-vault-nightly.sh`, `run-vault-weekly.sh`
Thin stdout/stderr redirecting wrappers, matching the existing `run-*.sh` pattern.

### `scripts/wire-vault-cron.ts` (one-time)
Run once after build. Creates:
- Synthetic user `cli:vault-cron` with `owner` role on `ag-dd6c3e869f79`.
- Messaging group `cli / vault-cron / null` with `unknown_sender_policy='strict'` (the cron user is a pre-created owner, so no unknown-sender path ever fires).
- `messaging_group_agents` wiring with `engage_pattern='.'`, `engage_mode='pattern'`, `session_mode='per-thread'`.
- Deletes `ag-c795846fbaf3` (Vault Assignments) and `ag-7b1075557b60` (Vault Haiku Extractor), along with their orphan folders (`groups/vault/`, `groups/vault_haiku/`).

### `groups/telegram_vault/CLAUDE.md` (updated)
Adds a dispatch section matching on the leading `## NIGHTLY` / `## ASSIGNMENT` / `## WEEKLY` trigger line. The existing nightly processor prompt from v1 commit `192a392` is the basis.

## Error Handling

| Failure | Behavior |
|---------|----------|
| CLI socket not listening | Script exits non-zero, cron writes to `/tmp/vault-*.log`. Next cron tick retries. No persistent queue — up to 12h of missed triggers is acceptable because daily work repeats and nightly pipeline is idempotent. |
| Malformed `@Nando` line | Warn to stderr, skip line, continue scan. |
| Agent writeback failure | Next scan re-submits. Agent detects existing output file by slug and skips duplicate creation. After 3 submits in 24h without writeback, scanner skips line and logs warning. |
| Archive collides with open file | `os.rename` is atomic on Linux; Obsidian handles. No special handling. |
| Bootstrap race | `O_CREAT \| O_EXCL` — only one wins. |

## Testing

### Unit (pytest)
- `vault-scan.py` parser: fixture with 5 line shapes → correct classification (plain `@Nando`, checkbox `- [ ] @Nando`, already-processed with `→ [[...]]`, `/plan`, malformed).
- `archive-daily-notes.py`: tmpdir with files dated -5/-10/-15 days → only -15 moves.
- `bootstrap-daily-note.py`: no-today-note → creation; today-note present → idempotency.
- `vault-scan-state.db` dedup: 3-in-24h skips; staler entries don't.

### Integration
One test against a mock `cli.sock`: nightly trigger fires → assert inbound event delivered with correct `to` payload.

### Out of scope
The agent's vault work itself (prompt + CLAUDE.md + real session). Exercised in production.

## Out of Scope

- **Per-group nightly summary** (`nightly-summary.sh` in v1): separate feature, scheduled via nanoclaw's scheduled-tasks system, not cron. Tracked in post-swap backlog.
- **Dream-cycle scheduling**: `scripts/dream-cycle.py` is ported but not in cron. Tracked in post-swap backlog.
- **Rebuilding the `/plan` and `/perspectives` output post-processors**: the agent writes its own output directly via Write/Edit, so no post-processor is needed beyond what the prompt specifies.

## Expected LOC

~500 lines total:
- `archive-daily-notes.py` ~80
- `bootstrap-daily-note.py` ~60
- `vault-scan.py` ~200 (parser + dedup SQLite)
- `vault-nightly.py` ~50
- `vault-weekly.py` ~50
- `wire-vault-cron.ts` ~80
- `run-*.sh` wrappers ~20
- Tests ~250

Compared to v1's 1212 lines in `src/vault-watcher.ts`.
