# Vault Pipeline

How the cron-driven Obsidian-vault automation routes daily work to a single
Sonnet-backed agent via the CLI admin socket, what each component does, and
how to extend or debug it.

**Superseded document:** v1's `src/vault-watcher.ts` (1212 lines, removed in
the v2 swap). The v2 replacement is ~500 LOC split across five Python
scripts, one TypeScript wiring script, and a gitignored CLAUDE.local.md for
the agent. See:

- Spec: [superpowers/specs/2026-04-24-vault-watcher-design.md](superpowers/specs/2026-04-24-vault-watcher-design.md)
- Plan: [superpowers/plans/2026-04-24-vault-watcher.md](superpowers/plans/2026-04-24-vault-watcher.md)
- Agent instructions (canonical): [vault-agent-instructions.md](vault-agent-instructions.md)

## Design Principles

- **No long-running process of our own.** The host already runs
  nanoclaw; scheduling is cron's job. A second daemon would be load-bearing
  for nothing.
- **CLI socket is the admin injection point.** Any trusted sender that can
  speak the one-line JSON protocol on `data/cli.sock` routes through the
  normal host pipeline: router → session DB → container → delivery.
- **Agent does the intelligence and the writeback.** The cron scripts don't
  parse meaning or edit files. They detect work and submit prompts; the
  agent reads the note, does the task, writes output, and rewrites the
  source line with a `→ [[...]]` marker. If writeback fails, the next scan
  notices the missing marker and resubmits.
- **Idempotent by default, rate-limited as a backstop.** Scanner submits
  are safe to repeat (the agent detects prior output by slug). A SQLite
  dedup table caps resubmits at 3 per line per 24h so a broken prompt
  can't loop forever.

## End-to-End Flow

```
cron (user crontab, 5 entries)
  ├── 03:00  run-archive-daily-notes.sh   → archive-daily-notes.py   (pure FS)
  ├── 03:05  run-bootstrap-daily-note.sh  → bootstrap-daily-note.py  (pure FS)
  ├── 03:15  run-vault-nightly.sh         → vault-nightly.py         ─┐
  ├── 0 8-20  run-vault-scan.sh           → vault-scan.py            ─┤
  └── Sun 10  run-vault-weekly.sh         → vault-weekly.py          ─┤
                                                                       │
                                                                       ▼
                                             scripts/lib/send_cli_message.py
                                                                       │
                                                      one-line JSON, SOCK_STREAM
                                                                       ▼
                                                        data/cli.sock (admin socket)
                                                                       │
                                                      src/channels/cli.ts — maps
                                                      JSON → inbound event with
                                                      senderId = "cli:vault-cron"
                                                                       │
                                                                       ▼
                                                 src/router.ts — resolves
                                                 messaging_group cli/vault-cron,
                                                 gates on unknown_sender_policy
                                                                       │
                                                                       ▼
                                        session-manager: per-thread session keyed
                                        by threadId (e.g. "assignment-<stem>-<hash>",
                                        "nightly-YYYY-MM-DD", "weekly-YYYY-MM-DD")
                                                                       │
                                                                       ▼
                            container spawn (or wake existing session):
                            image=nanoclaw-agent, CWD=/workspace/agent,
                            /workspace/extra/vault mounted RW (see Mount Requirements)
                                                                       │
                                                                       ▼
                                            Claude Sonnet reads CLAUDE.md + msg,
                                            dispatches on trigger header
                                            (## ASSIGNMENT / ## NIGHTLY / etc.),
                                            writes output file to vault,
                                            rewrites source line via Edit tool
                                                                       │
                                                                       ▼
                                          outbound message delivered to CLI adapter
                                          (visible in logs/nanoclaw.log); next scan
                                          sees "→ [[...]]" marker on source line
                                          and skips.
```

## Components

### `scripts/archive-daily-notes.py`

Pure filesystem operation, no CLI socket. Walks `<vault>/Daily Notes/` and
moves any `YYYY-MM-DD.md` file where the date is more than 10 days in the
past into `<vault>/Daily Notes/Archive/`. Skips the `Archive/` subfolder
itself and any file whose name doesn't parse as a date. Guards against
overwriting an existing Archive entry (paranoia for clock skew).

Mirrors v1's `archiveOldDailyNotes()`.

### `scripts/bootstrap-daily-note.py`

Pure filesystem operation. Ensures `<vault>/Daily Notes/YYYY-MM-DD.md`
exists for *today*. If missing, creates it from `<vault>/Templates/Daily
Note.md` (with `{{date}}` substituted) or from a built-in skeleton if the
template file is absent. Uses `O_CREAT | O_EXCL` so two bootstrap runs
can't race and overwrite each other.

Mirrors v1's `ensureDailyNoteExists()`.

### `scripts/vault-scan.py`

The workhorse. Walks `<vault>/Daily Notes/` (excluding `Archive/`) and
`<vault>/Projects/`. For each unprocessed job line, emits one CLI-socket
message.

**Parser** (regexes; stdlib `re`):

| Pattern | Example | Kind |
|---------|---------|------|
| `^(\s*-\s*\[[ xX]\]\s*)?@Nando\s*:?\s*(.+)$` | `- [ ] @Nando draft memo` | `assignment` |
| `^\s*/plan\s+(.+)$` | `/plan launch RAMP beta` | `plan` |
| `^\s*/perspectives\s+(.+)$` | `/perspectives hire vs contract` | `perspectives` |

**Skipped lines** (never yield a job):

- Any line containing `→ [[` (writeback marker — agent already finished).
- `- [x] @Nando ...` without a marker (checked but not linked — treated as done).
- Empty instruction (`@Nando` with nothing after it).

**Prompt shape** (same for all three kinds, only the header + output
hint differ):

```
## ASSIGNMENT           ← or ## PLAN / ## PERSPECTIVES
source: Daily Notes/2026-04-24.md
line: - [ ] @Nando draft memo about...
line_hash: 1afde04f

full_note:
```<dynamic fence>
<entire file contents>
```<dynamic fence>

Write your output to /workspace/extra/vault/Nando/YYYY-MM-DD-<slug>.md.
Then edit the source line in /workspace/extra/vault/Daily Notes/2026-04-24.md
from "- [ ] @Nando ..." to "- [x] @Nando ... → [[Nando/YYYY-MM-DD-<slug>]]".
```

The dynamic fence picks a backtick run longer than any run in the note, so
notes containing ` ``` ` blocks round-trip safely.

**Thread ID** (determines session identity): `<kind>-<file_stem>-<line_hash>`
where `line_hash = sha256(original_line)[:8]`. This means:

- Same line, same file → same session (agent context persists across retries).
- Re-phrasing the line → new session (agent won't get confused by prior state).
- Two files with the same `@Nando` line → separate sessions (stems differ).

### `scripts/vault-nightly.py`

Pure trigger sender. At 03:15, reads yesterday's daily note (if present),
packages it into a `## NIGHTLY` prompt, and submits on thread
`nightly-YYYY-MM-DD`. The agent's CLAUDE.local.md contains the actual
nightly processor instructions (extract meetings, decisions, outcomes,
sessions, preferences). If yesterday's note doesn't exist, exits 0 without
sending.

### `scripts/vault-weekly.py`

Pure trigger sender. Sunday at 10:00, lists the prior seven daily notes
that exist, submits on thread `weekly-YYYY-MM-DD`. The agent's
CLAUDE.local.md contains the weekly roll-up instructions.

### `scripts/lib/send_cli_message.py`

Shared helper. Serialises a message payload as one JSON line and writes it
to `data/cli.sock`. Key parameters:

| Param | Example | Notes |
|-------|---------|-------|
| `channel_type` | `"cli"` | Always `cli` for vault traffic. |
| `platform_id` | `"vault-cron"` | Must match the messaging_group's `platform_id`. |
| `text` | `"## ASSIGNMENT\n..."` | Full prompt. |
| `thread_id` | `"assignment-2026-04-24-1afde04f"` | Drives session identity. |
| `sender_id` | `"cli:vault-cron"` | Load-bearing — see "Unknown-sender policy" below. |

### `scripts/lib/vault_scan_state.py`

Minimal SQLite CRUD for dedup. One table:

```sql
CREATE TABLE scan_state (
    file_path       TEXT NOT NULL,
    line_hash       TEXT NOT NULL,
    submit_count    INTEGER NOT NULL DEFAULT 0,
    first_submit_ts REAL NOT NULL,
    last_submit_ts  REAL NOT NULL,
    PRIMARY KEY (file_path, line_hash)
);
```

API:

- `should_submit(path, hash)` → `True` unless count ≥ 3 *and* the oldest entry
  is within 24h. This means after 3 submits in 24h, the line is blocked until
  either 24h passes from the first submit or the agent rewrites the line
  (which removes it from the parser's output).
- `record_submit(path, hash)` → upsert; increments count and updates
  `last_submit_ts`.
- `clear(path, hash)` → delete. Not called during scans (the parser's
  "skip lines with writeback marker" covers the happy path); reserved for
  manual recovery.

DB file: `data/vault-scan-state.db` (gitignored).

### `scripts/wire-vault-cron.ts` (one-time)

Run once per install with `pnpm exec tsx scripts/wire-vault-cron.ts`. On a
machine where the wiring already exists, re-running is a no-op. Creates in
`data/v2.db`:

1. User `cli:vault-cron` (kind=`bot`, display=`Vault Cron`).
2. `user_roles` entry: `cli:vault-cron` is owner of `ag-dd6c3e869f79`.
3. Messaging group `cli / vault-cron` with
   `unknown_sender_policy='strict'`. The strict policy is safe because the
   cron user is a pre-created owner — the unknown-sender path never fires
   for legitimate cron traffic, but any other sender trying to inject via
   this mg gets dropped.
4. Wiring row in `messaging_group_agents`:
   `engage_mode='pattern', engage_pattern='.', session_mode='per-thread',
   priority=0`. The pattern `.` matches any non-empty message (since every
   cron prompt has a trigger header on the first line).
5. Deletes orphan agent_groups `ag-c795846fbaf3` (Vault Assignments) and
   `ag-7b1075557b60` (Vault Haiku Extractor) and their filesystem folders
   `groups/vault/`, `groups/vault_haiku/`. Both were collapsed into the
   single vault agent during the v2 rebuild.

### `scripts/run-*.sh` cron wrappers

Five thin Bash wrappers, one per Python entry point. Each:

1. `cd "$(dirname "$0")/.."` — pins CWD to the nanoclaw repo root so
   relative paths (`data/cli.sock`, `data/vault-scan-state.db`) resolve.
2. `flock -n` guards against overlapping runs if a previous invocation
   hasn't finished when cron fires the next one (mostly relevant for
   `run-vault-scan.sh`).
3. `exec python3 scripts/<name>.py ...` with `--vault`, `--socket`,
   `--state-db` where applicable. Stderr is merged into stdout; the
   crontab entries redirect both to `/tmp/vault-<name>.log`.

## Agent Group

Single agent:

- **Name:** Vault Nightly Processor
- **ID:** `ag-dd6c3e869f79`
- **Folder:** `groups/telegram_vault/`
- **Model:** Claude Sonnet (set via per-group model override; see
  `src/container-config.ts`).

**Filesystem layout** (host-side, gitignored):

```
groups/telegram_vault/
├── CLAUDE.md                  # composed at spawn (@./.claude-shared.md + fragments)
├── CLAUDE.local.md            # per-group instructions — CANONICAL AT docs/vault-agent-instructions.md
├── container.json             # additionalMounts, skills, model — see Mount Requirements
├── .claude-fragments/         # trait/module fragments included by CLAUDE.md
├── .claude-shared.md -> /app/CLAUDE.md   # symlink to shared container code block
└── logs/                      # agent's own logs dir (writable)
```

The agent dispatches on the trigger-type header (first `##` heading on the
first line of the prompt). The dispatch table and the flows are spelled
out in [docs/vault-agent-instructions.md](vault-agent-instructions.md).

## Mount Requirements

The vault container MUST mount the real Obsidian vault read-write.
Configured in `groups/telegram_vault/container.json`:

```json
"additionalMounts": [
  {
    "hostPath": "/home/claude-agent/vault",
    "containerPath": "vault",
    "readonly": false
  }
]
```

This places the vault at `/workspace/extra/vault` inside the container
(mount-security module prefixes relative container paths with
`/workspace/extra/`). All agent-side paths in CLAUDE.local.md — `Nando/`,
`Plans/`, `Perspectives/`, `Daily Notes/`, `Meetings/`, `Decisions/`,
`Outcomes/` — are under that root.

**Host-side prereq:** `~/.config/nanoclaw/mount-allowlist.json` must
include a matching `allowedRoots` entry with `allowReadWrite: true` for
`/home/claude-agent/vault`. Without that, the mount-security module
rejects the mount at spawn time (logged as `Additional mount REJECTED`)
and the agent starts without vault access.

## Message Identity and Routing

### `senderId` and unknown-sender policy

`cli/vault-cron` is configured with `unknown_sender_policy='strict'`. By
default the CLI adapter stamps every inbound with `senderId = "cli:local"`
(see `src/channels/cli.ts`). That sender is NOT a member/owner of the
vault agent group — so without an override, every cron submit gets
dropped at the router with `MESSAGE DROPPED — unknown sender (strict
policy)` and `accessReason=not_member`.

The cron helper passes `sender_id="cli:vault-cron"` explicitly. The CLI
adapter honours that field on the JSON payload, so the inbound event
arrives with the right identity, and `canAccessAgentGroup` resolves it as
the owner role created by `wire-vault-cron.ts`.

This is load-bearing. If you add a new cron entry that calls
`send_cli_message.send()`, pass the `sender_id`. Forgetting it is silent
— the drop shows up in logs but the script exits 0.

### Thread IDs → sessions

`session_mode='per-thread'` means every unique `threadId` gets its own
session. The cron scripts construct thread IDs deterministically:

| Trigger | Thread ID format | Why |
|---------|------------------|-----|
| assignment / plan / perspectives | `<kind>-<stem>-<line_hash>` | Distinct line → distinct session; retries of the *same* line share context. |
| nightly | `nightly-YYYY-MM-DD` | One session per day's nightly run. |
| weekly | `weekly-YYYY-MM-DD` | One session per Sunday's roll-up. |

Stale sessions get killed by the host-sweep absolute-ceiling timeout
(`logs/nanoclaw.log` shows `Killing container ... reason="absolute-ceiling"`).
A follow-up message on the same thread ID wakes a new container with the
same session DB, so the agent resumes where it left off on the poll-loop side.

## Cron Schedule

Installed in the user crontab (NOT in the repo):

```
# vault-watcher (added 2026-04-24)
0 3 * * *   .../scripts/run-archive-daily-notes.sh  >> /tmp/vault-archive.log 2>&1
5 3 * * *   .../scripts/run-bootstrap-daily-note.sh >> /tmp/vault-bootstrap.log 2>&1
15 3 * * *  .../scripts/run-vault-nightly.sh        >> /tmp/vault-nightly.log 2>&1
0 8-20 * * * .../scripts/run-vault-scan.sh          >> /tmp/vault-scan.log 2>&1
0 10 * * 0  .../scripts/run-vault-weekly.sh         >> /tmp/vault-weekly.log 2>&1
```

Why these times:

- **03:00 archive → 03:05 bootstrap**: 5-minute gap so the archive run
  can finish before today's note is created. Archive ops are atomic
  `os.rename`s so the gap is belt-and-suspenders.
- **03:15 nightly**: 10 minutes after bootstrap, so today's note exists
  when nightly references yesterday's.
- **08:00–20:00 hourly scan**: work hours. Lower bound leaves room for
  morning captures; upper bound avoids overlapping with the nightly
  pipeline's window.
- **Sunday 10:00 weekly**: matches the existing monthly-vault cadence
  (also 10:00 Sun); the two don't collide because the weekly runs every
  Sunday and the monthly runs on the 1st.

## Failure Modes

| Failure | Behavior | Recovery |
|---------|----------|----------|
| nanoclaw service down (no `data/cli.sock`) | Helper raises `FileNotFoundError`; scripts log and exit 1. State DB not updated. | Next cron tick retries. Up to 12h of missed triggers is acceptable. |
| Malformed `@Nando` line (empty instruction, etc.) | Parser skips; stderr warn. | Fix the line manually; next scan picks it up. |
| Agent writeback fails but output file was written | Next scan still sees `- [ ] @Nando ...` (no marker); resubmits. Agent sees the existing output file by slug and skips rewriting. | Self-correcting in 1 hour. |
| Agent fails entirely (model error, OOM, etc.) | No output, no writeback. Next scan resubmits. | After 3 failures in 24h, dedup blocks the line — log stays at WARNING. |
| `unknown_sender_policy='strict'` drops the message | `logs/nanoclaw.log` shows `MESSAGE DROPPED — unknown sender`. Script already exited 0. | Fix `sender_id` in whatever caller forgot it; re-run. |
| Vault mount missing / rejected | Agent reports "vault isn't mounted". Output goes to `groups/telegram_vault/vault/...` (cruft). Source line not rewritten; next scan resubmits forever until manually blocked. | Restore the `additionalMounts` entry in `container.json`; restart the container (next message will spawn a fresh one). Delete any stray `groups/telegram_vault/vault/` directory. |
| Bootstrap race (two runs at once) | `O_CREAT \| O_EXCL`: one wins, the other logs "already exists" and exits 0. | None needed. |
| Archive collides with existing Archive entry | Script refuses to overwrite; stderr warns. | Usually means a previous run moved the file but the clock went backwards; investigate manually. |

## Testing

Tests live in `scripts/tests/` and run via the project-local venv:

```bash
.venv-scripts/bin/pytest scripts/tests/ -v
```

Coverage (39 tests):

- **Parser** (6 unit tests): every line shape the scanner might see.
- **Scanner** (9 end-to-end tests against a mock Unix socket):
  submission, dedup, archive-skip, Projects walk, writeback detection,
  missing-socket cleanliness, multi-backtick fencing.
- **ScanState** (7 tests): 3-in-24h blocking, boundary, different-line
  independence, persistence, 24h boundary.
- **archive + bootstrap** (9 tests): dateboundary, idempotency, no
  template fallback, non-date files.
- **nightly + weekly** (5 tests): prompt construction, thread IDs,
  missing-file tolerance, missing-socket cleanliness.

Not covered (exercised in production only): the agent's actual vault
work — writing meetings, decisions, outcomes. The agent is behaviour-graded
by Vasco.

## Extending

### Adding a new trigger type (e.g. `/research`)

1. Add a regex in `scripts/vault-scan.py` alongside `ASSIGN_RE` / `PLAN_RE` / `PERSPECTIVES_RE`.
2. Add the kind to the parser's yield logic and to `build_prompt()` with
   its own header (`## RESEARCH`) and output hint.
3. Add a dispatch row and a flow in `docs/vault-agent-instructions.md`
   and copy into `groups/telegram_vault/CLAUDE.local.md`.
4. Add a unit test for the parser in `scripts/tests/test_vault_scan.py`.

No host code changes needed.

### Adding a new scheduled trigger (like nightly/weekly but for, say, quarterly)

1. Copy `scripts/vault-nightly.py` → `scripts/vault-quarterly.py`, adjust
   prompt header (`## QUARTERLY`) and thread ID format.
2. Copy the `run-vault-nightly.sh` wrapper → `run-vault-quarterly.sh`.
3. Add a dispatch row + flow section to the agent instructions.
4. Add a crontab entry.
5. Add a test analogous to `test_vault_nightly.py`.

### Moving the vault path (e.g. new user, different host)

Two host-side config changes, no code changes:

1. Update `~/.config/nanoclaw/mount-allowlist.json` with the new
   allowedRoots path.
2. Update `groups/telegram_vault/container.json`'s `additionalMounts[0].hostPath`.
3. Update `--vault` defaults (CLI flag takes precedence; the wrappers
   use `$HOME/vault` by default) OR update the `run-*.sh` wrappers.

## Debug Quick Reference

```bash
# Is nanoclaw running?
ls -l data/cli.sock                      # socket must exist
systemctl --user status nanoclaw         # Linux

# Any vault traffic in the last hour?
grep -E 'vault-cron|ag-dd6c3e869f79' logs/nanoclaw.log | tail -30

# Did the scanner find the jobs I expected?
./scripts/run-vault-scan.sh              # stderr shows submitted jobs

# What's the dedup state?
sqlite3 data/vault-scan-state.db 'SELECT * FROM scan_state;'

# Reset dedup for one line (rare)
sqlite3 data/vault-scan-state.db "DELETE FROM scan_state WHERE file_path='Daily Notes/<DATE>.md' AND line_hash='<HASH>';"

# Is the vault mount actually reaching the container?
docker ps --filter name=telegram_vault
docker inspect <container_name> --format '{{range .Mounts}}{{.Source}} -> {{.Destination}}{{"\n"}}{{end}}' | grep vault

# What did the agent see and do?
docker logs <container_name>             # includes [poll-loop] Result: ...

# Manually fire a trigger (pre-production test)
./scripts/run-vault-nightly.sh           # sends ## NIGHTLY for yesterday
./scripts/run-vault-weekly.sh            # sends ## WEEKLY for last 7 days
./scripts/run-vault-scan.sh              # scans + submits any new jobs
```

## Out of Scope (Intentionally)

The following existed in v1's vault-watcher but are deliberately NOT
included in v2's pipeline:

- **Per-group nightly summary** (v1's `nightly-summary.sh`): different
  feature. Will be rebuilt on nanoclaw's native scheduled-tasks system,
  not cron.
- **Dream cycle** (`scripts/dream-cycle.py`): ported as a payload
  script but not wired into cron. Backlogged.
- **Output post-processors for `/plan` / `/perspectives`**: the agent
  writes its own output via the Edit tool, so no post-processor is
  needed beyond what CLAUDE.local.md specifies.
