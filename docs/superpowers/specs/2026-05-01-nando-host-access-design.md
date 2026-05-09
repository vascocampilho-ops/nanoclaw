# Nando Host Access — Privileged Admin Agent Group

**Date:** 2026-05-01
**Status:** Design approved, pending implementation plan
**Scope:** Give `telegram_main` (Nando) overview and admin powers across the user's host — project filesystem, user crontab, user-level systemd, journals — without losing the per-group container isolation that protects `telegram_finance`, `telegram_medical`, etc.

## Background

NanoClaw v2 isolates each agent group inside a per-session Docker container with narrow mounts (session DBs, group folder, agent-runner src). This is good for sandboxing finance, medical, fitness, and vault agents — but it means Nando (the user's general-purpose assistant) can't answer operational questions like "change vault autosync to start at 6am" because the host crontab and the rest of `/home/claude-agent` are invisible inside the container.

The user wants one agent — Nando, on the existing telegram_main DM — to have meaningful overview of the whole setup, without spinning up a parallel uncontained "brain" runtime or a separate admin DM. Other agent groups must remain narrowly scoped.

## Decisions

| Decision | Choice | Rationale |
|---------|--------|-----------|
| Where does the admin live? | Repurpose `telegram_main` (option a) | One Vasco, one Nando. Reuses existing context, memory, approvals, channel wiring. Splitting into a `telegram_admin` group means two privileged containers and a contact the user has to remember to message. |
| How does Nando reach the host filesystem? | Allowlisted broad RW mounts under `/workspace/host/` | Free-form `Bash`/`Read`/`Edit`/`Grep` over the project tree matches the "overview" goal. The alternative (host-side MCP server with typed read/write RPCs) was rejected as micromanagement-heavy for open-ended tasks. |
| How does Nando act on the running OS (cron, systemd, journals)? | Three host-side MCP tools backed by a single admin daemon on a Unix socket | Container runs as `node`; user's crontab and `systemctl --user` need to run as `claude-agent`. A daemon in the host process is already that user. Same pattern as the existing `cli.sock`. |
| Approval gating | Only on `cron.write` and `systemd.{start,stop,restart}` | Filesystem writes are not approval-gated — that would re-introduce the micromanagement problem. Boundaries on filesystem writes live in CLAUDE.md as rules Nando follows. |
| Approver routing | Inline confirmation in the same DM | Vasco is both requester and approver. Spawning a separate approval DM would be theater. The standard `pickApprover` path is the fallback for non-interactive flows. |
| Which other agent groups get this? | None | telegram_finance, telegram_fitness, telegram_medical, telegram_vault keep their current narrow mounts and do not get the `admin.sock`. |

## Architecture

```
                       ┌───────── nanoclaw host process (user: claude-agent) ─────────┐
                       │                                                              │
                       │   ┌─ admin daemon (src/modules/admin-host/) ─┐                │
                       │   │   listens on data/admin.sock              │                │
                       │   │   ops: cron.{read,write}                  │                │
                       │   │        systemd.{status,start,stop,        │                │
                       │   │                 restart,list}             │                │
                       │   │        journal.tail                       │                │
                       │   │   audit log → data/admin-audit.log        │                │
                       │   └─────────────────────┬─────────────────────┘                │
                       │                         │                                      │
                       │              admin.sock (Unix socket)                          │
                       │                         │                                      │
                       └─────────────────────────┼──────────────────────────────────────┘
                                                 │
                                  ┌──── mounted into telegram_main only ────┐
                                  │                                          │
       ┌──────────────── per-session container (telegram_main) ─────────────────┐
       │                                                                        │
       │   /workspace/host/        ← allowlisted RW (excludes credentials)      │
       │       nanoclaw/                                                        │
       │       vault/                                                           │
       │       backtest/                                                        │
       │       Ai-tutor/                                                        │
       │       finance-tracker/                                                 │
       │       scripts/                                                         │
       │   /tmp/                   ← RO (cron logs)                             │
       │                                                                        │
       │   MCP tools:  manage_cron, systemctl_user, journalctl_user             │
       │   (container/agent-runner/src/mcp-tools/admin-host.ts)                 │
       │   wired in via groups/telegram_main/container.json only                │
       │                                                                        │
       └────────────────────────────────────────────────────────────────────────┘

       Other agent groups (telegram_finance, telegram_medical, ...): unchanged.
       No /workspace/host mount, no admin.sock, no admin tools.
```

## Components

### Mounts — `groups/telegram_main/container.json`

Add to `additionalMounts` via the `manage-mounts` skill:

| Host path | Container path | Mode | Purpose |
|---|---|---|---|
| `/home/claude-agent/nanoclaw` | `/workspace/host/nanoclaw` | RW | source, scripts, logs, group configs |
| `/home/claude-agent/vault` | `/workspace/host/vault` | RW | Obsidian vault |
| `/home/claude-agent/backtest` | `/workspace/host/backtest` | RW | backtest framework + monthly signal scripts |
| `/home/claude-agent/Ai-tutor` | `/workspace/host/Ai-tutor` | RW | Socratic RPG tutor |
| `/home/claude-agent/finance-tracker` | `/workspace/host/finance-tracker` | RW | personal finance |
| `/home/claude-agent/scripts` | `/workspace/host/scripts` | RW | host scripts (e.g. `sync-vault.sh`) |
| `/tmp` | `/workspace/host/tmp` | RO | cron logs |

Explicitly excluded (host paths must not appear in `additionalMounts`):
- `~/.claude/` — Anthropic credentials, OAuth tokens, settings
- `~/.ssh/`, `~/.git-credentials`, `~/.gitconfig*` — keystores (note: nanoclaw already RO-mounts the relevant git creds via a separate, narrower path; that mount is unchanged)
- `groups/telegram_*` other than `telegram_main` itself

The `manage-mounts` skill validates each entry against the mount-security allowlist. Any path outside `/home/claude-agent/` is rejected by default.

### Admin daemon — `src/modules/admin-host/`

A small Node module booted from `src/index.ts` alongside other host services. Listens on `data/admin.sock`. The socket is created with mode `0600` and is bind-mounted RO into the telegram_main container at `/workspace/admin.sock`.

Protocol: one-shot JSON request/response, mirroring `cli.sock`.

```jsonc
// request
{ "op": "cron.write", "args": { "content": "<full crontab>" }, "request_id": "<uuid>" }

// response (auto-approved, read-only)
{ "ok": true, "result": "<crontab text>" }

// response (pending approval)
{ "ok": false, "pending": true, "approval_id": "<id>" }
// → followed by a second message after approval resolves
{ "ok": true, "result": "ok", "approval_id": "<id>" }
```

Operations:

| Op | Args | Approval | Implementation |
|---|---|---|---|
| `cron.read` | — | no | `crontab -l` |
| `cron.write` | `content: string` | yes | diff vs current → approval prompt with unified diff → `crontab -` on `<<<` content |
| `systemd.status` | `unit: string` | no | `systemctl --user status <unit>` |
| `systemd.list` | — | no | `systemctl --user list-units --no-pager` |
| `systemd.start` | `unit: string` | yes | `systemctl --user start <unit>` |
| `systemd.stop` | `unit: string` | yes | `systemctl --user stop <unit>` |
| `systemd.restart` | `unit: string` | yes (with self-restart guard) | `systemctl --user restart <unit>` |
| `journal.tail` | `unit: string`, `lines: number` (default 100, max 1000) | no | `journalctl --user -u <unit> -n <lines> --no-pager` |

**Self-restart guard.** When `systemd.restart` is called with `unit === "nanoclaw"`:
1. Approval prompt prefixed with `WARNING: this will terminate the current session.`
2. On approval, the daemon replies `ok` to the container (so the agent can post "restarting now" to the user) **before** sleeping 5 seconds and then issuing the `systemctl restart` call. This sequence increases the chance the user-visible message lands before the host process dies.

**Trading-cron sentinel.** When `cron.write` is called, if the diff removes or modifies either of the two trading-signal cron lines (`0 8 21 * *` → `run-eur-rotation.sh`, `5 8 21 * *` → `run-pension-allocation.sh`), the approval prompt is prefixed with `NOTE: this changes a monthly signal cron.` This is a forward-looking guard — today these scripts only generate signals once a month, but if execution is added later, the warning is already there.

**Audit.** Every request appends to `data/admin-audit.log` (JSON-lines), append-only, weekly rotation. Lives under `data/` (alongside `v2.db` and `cli.sock`) rather than `logs/` because it's an operational record of state-changing actions, not diagnostic output. Format:

```jsonc
{ "ts": "2026-05-01T14:32:11Z", "agent_group_id": "ag-...", "op": "cron.write",
  "args_summary": "117 lines, 1 line changed", "approval": "approved",
  "approver": "telegram:vasco", "result": "ok", "duration_ms": 1842 }
```

### Container-side MCP tools — `container/agent-runner/src/mcp-tools/admin-host.ts`

Three thin tools, all of which RPC the local `/workspace/admin.sock`:

- `manage_cron({ op: "read" | "write", content?: string })`
- `systemctl_user({ op: "status" | "list" | "start" | "stop" | "restart", unit?: string })`
- `journalctl_user({ unit: string, lines?: number })`

Registered in `container/agent-runner/src/mcp-tools/index.ts` only when the agent group's `container.json.tools` list opts in. telegram_main's `container.json` adds them; no other group does.

When approval is pending, the tool blocks awaiting the second daemon reply. The daemon resolves approval through the existing `src/modules/approvals/primitive.ts` (`pickApprover` + `pickApprovalDelivery`). For the common case where the requesting user is also the resolved approver (Vasco DMing Nando), the delivery picker should return the same `messaging_group` so the prompt — including any diff or warning prefix — lands as an inline reply in the same DM thread. If a future flow triggers admin from a non-Vasco context (e.g., a scheduled task), `pickApprover` falls back to the standard global-admin DM.

### CLAUDE.md update — `groups/telegram_main/CLAUDE.md`

Add a new section, `## Host Access`, covering:

1. **What's mounted where** — the table above with one-line cross-refs to each project's CLAUDE.md.
2. **Host tools and when to use them** — `manage_cron`, `systemctl_user`, `journalctl_user`. Note that `*.write`/`*.start`/`*.stop`/`*.restart` show an inline approval prompt; read-only ops do not.
3. **Verify-before-edit ritual** — for any path on the do-not-touch list, post one line ("About to edit X. Reason: Y. Proceed?") and wait for "yes" before calling `Edit`/`Write`. Self-imposed, not container-enforced.

**Do-not-touch list (initial):**
- `~/scripts/run-eur-rotation.sh`, `~/scripts/run-pension-allocation.sh` — monthly signal entrypoints
- `~/backtest/strategies/` — strategy implementations
- `~/nanoclaw/data/v2.db` and `~/nanoclaw/data/v2-sessions/*/` — central DB and session DBs; corruption wedges the host
- The two trading-signal cron lines (belt-and-suspenders on top of the daemon-side sentinel)

The list lives in CLAUDE.md so it can be edited as the setup evolves.

## Rollout

Three phases, each independently verifiable.

### Phase 1 — Mounts

- Update `groups/telegram_main/container.json` with the seven additional mounts via the `manage-mounts` skill.
- Rebuild the telegram_main container image (it has a custom one per the credential-mount fix on 2026-04-27).
- Restart nanoclaw.

Verify positive:
- Nando responds to "what's in `/workspace/host/`" with the seven directories
- Nando reads `~/scripts/sync-vault.sh` content
- Nando edits a vault note and the change appears in Obsidian

Verify negative:
- Nando attempting `cat /workspace/host/.claude/.credentials.json` fails (path not mounted)
- `telegram_finance` still has its narrow mounts only — `ls /workspace/host` returns "no such directory"

### Phase 2 — Admin daemon and tools

- Build `src/modules/admin-host/` with the daemon, request/response protocol, audit logger, and the trading-cron and self-restart guards.
- Add socket creation + cleanup to `src/index.ts` boot/shutdown.
- Add `container/agent-runner/src/mcp-tools/admin-host.ts` with the three tools.
- Register tools in `container/agent-runner/src/mcp-tools/index.ts` behind a `container.json.tools` opt-in.
- Update `groups/telegram_main/container.json` to (a) opt into the three tools, (b) bind-mount `data/admin.sock` RO to `/workspace/admin.sock`.
- Rebuild image and restart.

Verify end-to-end:
- "What crons do I have?" → `cron.read` → list rendered, no approval
- "Change vault autosync to start at 6am" → `cron.write` with diff → inline approval prompt → "yes" → `crontab -l` confirms `*/5 6-21 * * *`
- "Show last 50 lines from the nanoclaw service" → `journal.tail` → output rendered
- "Restart nanoclaw" → approval prompt with `WARNING: this will terminate the current session.` → "yes" → "restarting now" message lands → service comes back, next message resumes
- Negative: from `telegram_finance`, ask "show me the crontab" → tool not registered, fails cleanly

### Phase 3 — CLAUDE.md and do-not-touch

- Add `## Host Access` to `groups/telegram_main/CLAUDE.md` with the table, tool descriptions, verify-before-edit ritual, and do-not-touch list.
- Smoke test: ask Nando "tidy up the scripts dir" — expect it to ask before touching `run-eur-rotation.sh` or `run-pension-allocation.sh`.

## Out of Scope

Deferred to a follow-up design conversation if a real need surfaces:

- Per-tool approval policies beyond the read/write split (e.g., per-unit allowlists for `systemctl`).
- A general "host shell" tool. Explicitly *not* added — the broad mounts plus the three structured tools cover the goal. A bare-shell host tool is its own threat-model conversation.
- A second tier of agent self-modification (direct source edits via draft/activate flow). Already noted as future work in `nanoclaw/CLAUDE.md` independently of this design.
- Cross-host operations or remote admin. Single-host only.

## Threat Model (Summary)

Three real risks, all already mitigated:

1. **Prompt injection via inbound DM** (forwarded message, transcribed audio, vault content the user pulls into the conversation). Approval gates on `cron.write` and `systemd.{start,stop,restart}` catch the highest-impact actions; the verify-before-edit ritual catches load-bearing filesystem writes.
2. **Nando proactively "tidying up" load-bearing files.** CLAUDE.md do-not-touch list + the verify-before-edit ritual.
3. **Credential leak via mounts.** Carve-out in Section 1: `~/.claude/`, `~/.ssh/`, and keystores are not in `additionalMounts`. Mount-security allowlist enforces this at the host.

Out of scope: container escape (same threat as today, just with broader mounts in the one privileged container), and any threat from an attacker who has DM-level access to Vasco's Telegram (already game-over without this design).
