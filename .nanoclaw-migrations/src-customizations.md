# Host-Side (`src/`) Customizations

11 feature areas. ~57 files changed (35 added, ~20 modified). The 18 files in `diffs/src_*.diff` are the authoritative reference for modified-file changes.

**Application order** (dependency-driven):

1. DB layer (schema, migrations, session-db)
2. Modules (admin-host, permissions, self-mod, mount-security)
3. Top-level wiring (index.ts, router.ts, container-runner.ts, session-manager.ts, host-sweep.ts)
4. Channels and helpers

---

## Feature 1: DB schema + session DB extensions

**Intent:** Adds columns and tables for model preferences, message failure marking, and channel-approval render metadata.

**Files (added):**
- `src/db/migrations/013-channel-approval-render-meta.ts` — adds `render_meta` JSON column to `pending_channel_approvals`

**Files (modified — see diffs):**
- `src/db/schema.ts` (`diffs/src_db_schema.ts.diff`) — type updates
- `src/db/migrations/index.ts` (`diffs/src_db_migrations_index.ts.diff`) — register migration 013
- `src/db/session-db.ts` (`diffs/src_db_session-db.ts.diff`) — added: `setSessionPreference`, `getSessionPreference`, `markMessageFailed`, model preference helpers
- `src/db/session-db.test.ts` (`diffs/src_db_session-db.test.ts.diff`)
- `src/db/sessions.ts` (`diffs/src_db_sessions.ts.diff`) — query helpers for sessions

**How to apply:**
1. Copy `src/db/migrations/013-channel-approval-render-meta.ts` from main tree.
2. Apply each `.diff` file via `git apply` (in worktree against upstream's version of each file). If `git apply` fails due to upstream changes, open the diff and the upstream file side-by-side and reapply manually.
3. Verify migration 013 is registered after upstream's last migration in `migrations/index.ts`.

**Conflict notes:** Upstream may have added new columns or migrations between base and HEAD. Check `git log upstream/main -- src/db/migrations/` for new migrations and ensure 013 number is still free (renumber if not).

---

## Feature 2: Admin-Host MCP daemon

**Intent:** Unix socket bridge that lets the agent (in a container) safely run host-side admin operations: read/write user crontab, control user systemd services, query journalctl. Approval-gated on writes.

**Files (added — copy whole subtree `src/modules/admin-host/` from main tree):**
- `src/modules/admin-host/audit.ts` + `audit.test.ts`
- `src/modules/admin-host/cron-ops.ts` + `cron-ops.test.ts`
- `src/modules/admin-host/daemon.ts` + `daemon.test.ts`
- `src/modules/admin-host/index.ts`
- `src/modules/admin-host/journal-ops.ts` + `journal-ops.test.ts`
- `src/modules/admin-host/protocol.ts` + `protocol.test.ts`
- `src/modules/admin-host/systemd-ops.ts` + `systemd-ops.test.ts`

**Files (modified — see diffs):**
- `src/index.ts` — startup wiring: spawn daemon, register approval handler, shutdown hook (`diffs/src_index.ts.diff`)

**How to apply:**
1. Copy all of `src/modules/admin-host/` from main tree into worktree.
2. In `src/index.ts`, add the daemon startup block from `diffs/src_index.ts.diff`. The daemon listens on a Unix socket at `data/admin-host/admin.sock` (path is configurable).
3. Approval handler: registered via the standard `registerApprovalHandler('admin_host_write', ...)` mechanism. Write operations (cron write, systemctl start/stop/restart) DM an approver via `pickApprover` + `pickApprovalDelivery` from `src/modules/approvals/primitive.ts`.

**Container-side counterpart:** see `container-customizations.md` Feature: "Admin-Host MCP tools".

**Mount requirement:** the agent group that uses these tools needs `data/admin-host/` mounted into its container at `/workspace/extra/admin/`. This is configured per-group, not globally.

**Conflict notes:** `src/index.ts` is heavily touched by upstream (boot/shutdown wiring). Apply the daemon registration after all of upstream's existing init code has run; daemon should be the last started service.

---

## Feature 3: Channel-approval multi-agent picker

**Intent:** When an unknown sender messages a channel that's wired to multiple eligible agents, the approver picks which agent to wire to (instead of "first eligible wins"). Owner-sender auto-wire fast path bypasses the picker.

**Files (added):**
- `src/modules/permissions/sender-extract.ts` — extracts sender ID from approval card click data
- `src/modules/permissions/wire-channel.ts` — `wireChannelToAgent` helper extracted from previous inline code

**Files (modified — see diffs):**
- `src/modules/permissions/channel-approval.ts` (`diffs/src_modules_permissions_channel-approval.ts.diff`) — picker card rendering, multi-agent flow
- `src/modules/permissions/channel-approval.test.ts` (`diffs/src_modules_permissions_channel-approval.test.ts.diff`)
- `src/modules/permissions/db/pending-channel-approvals.ts` (`diffs/src_modules_permissions_db_pending-channel-approvals.ts.diff`) — render_meta column read/write
- `src/modules/permissions/index.ts` (`diffs/src_modules_permissions_index.ts.diff`) — exports

**How to apply:**
1. Copy `sender-extract.ts` and `wire-channel.ts` from main tree.
2. Apply each `.diff` file. Verify migration 013 (added in Feature 1) provides the `render_meta` column referenced here.

**Conflict notes:** This is the area where the most recent fix landed (`1501147` on `2026-05-09`) — it added missing render metadata to fix card-click discarding the user's pick. Make sure the fix is preserved when reapplying — the diff captures it.

---

## Feature 4: Self-mod approval

**Intent:** Container-issued self-modification requests (install_packages, add_mcp_server) flow to admin approval before execution.

**Files (added):**
- `src/modules/self-mod/apply.ts` — handler that rebuilds image (for install_packages) and restarts container after approval
- `src/modules/self-mod/apply.test.ts`

**How to apply:** copy whole `src/modules/self-mod/` from main tree.

**Conflict notes:** Standalone module, no overlap with upstream.

---

## Feature 5: Mount security for runtime-created paths

**Intent:** Allow agent containers to access runtime-created paths via parent-dir fallback (instead of failing on "path doesn't exist"). Used by admin-host socket mount.

**Files (modified — see diff):**
- `src/modules/mount-security/index.ts` — fork allows runtime-created paths if parent dir is allowlisted

This file may not have a diff in `diffs/` if it didn't overlap with upstream. Check `git diff <BASE>..HEAD -- src/modules/mount-security/index.ts` against upstream's current version when applying.

**How to apply:** read fork's main-tree version and reapply changes against upstream's version (likely a small patch — added parent-dir fallback case).

---

## Feature 6: Per-message model selection (#hashtag)

**Intent:** User appends `#haiku`, `#sonnet`, `#opus` (or full model IDs) to a message; the host parses the hashtag, removes it from the text, sets `model_override` on the message row.

**Files (added):**
- `src/model-routing.ts` — hashtag parser
- `src/model-routing.test.ts`

**Files (modified):**
- `src/router.ts` — call `parseModelHashtag` before persisting message; populate `model_override` column

**How to apply:**
1. Copy `src/model-routing.ts` and its test from main tree.
2. In `src/router.ts`, locate where messages are written into `inbound.db` and add the hashtag parsing step. See `diffs/src_router.ts.diff` (router has many other modifications too — channel approval, immediate commands).

**Container-side counterpart:** see `container-customizations.md` Feature: "Per-message model override (hashtag parsing)".

---

## Feature 6b: Session-reset commands clear sticky model

**Intent:** `/clear` and `/newsession` should reset the sticky session preference set by `/model <name>`. Without this, a user who set `/model opus` once carries opus forward across every fresh session — surprising, since both commands are mentally "fresh start".

**Files (modified):**
- `src/command-gate.ts` — adds `SESSION_RESET_COMMANDS` set + `isSessionResetCommand()` helper
- `src/router.ts` — when `gate.action === 'pass'` and the message is a reset command, call `clearSessionPreference(inDb, MODEL_PREF_KEY)` before queueing the message

**Files (added):**
- `src/command-gate.test.ts` — covers the new helper (plain text, JSON chat-sdk payload, case sensitivity, non-matches)

**How to apply:**
1. In `command-gate.ts`, add `SESSION_RESET_COMMANDS = new Set(['/clear', '/newsession'])` and export `isSessionResetCommand(content)` (parses chat-sdk JSON the same way `gateCommand` does).
2. In `router.ts`, after the `gate.action === 'deny'` block and before the `'immediate'` block, add the conditional that opens `inDb` and calls `clearSessionPreference`. The command itself still flows through to the SDK / agent unchanged.

**Why not handle in container:** The sticky pref lives in inbound.db's `session_preferences` table — the container reads it via `getSessionPreference` but doesn't own it. Host owns the writes (set + clear) for symmetry with `/model`.

**Intent:** Pushes a periodic JSON snapshot (agent groups, sessions, token usage, context windows, 24h activity) to a monitoring dashboard.

**Files (added):**
- `src/dashboard-pusher.ts` — collects snapshot, posts to dashboard endpoint

**Dependency:** `@nanoco/nanoclaw-dashboard@^0.3.0` (in package.json).

**How to apply:** copy `src/dashboard-pusher.ts` from main tree. Wired in `src/index.ts` (see `diffs/src_index.ts.diff`).

**Conflict notes:** Optional feature; can be disabled by not loading the module if dashboard is not wanted.

---

## Feature 8: Groq audio transcription

**Intent:** Transcribes voice notes via Groq's Whisper API. Auto-maps MIME type to filename extension (e.g., `audio/ogg` → `.ogg`).

**Files (added):**
- `src/channels/groq-transcribe.ts`
- `src/channels/groq-transcribe.test.ts`

**Env:** `GROQ_API_KEY` (or via OneCLI vault).

**How to apply:** copy both files from main tree. Channel adapters (Telegram, WhatsApp, Discord) call `transcribeAudio` from this module when they receive voice content.

---

## Feature 9: Attachment safety

**Intent:** Validates filenames for path traversal (`..`, `/`, etc.) before writing attachments to disk. Defense-in-depth against hostile messages.

**Files (modified — see diff):**
- `src/attachment-safety.ts` (`diffs/src_attachment-safety.ts.diff`)

Likely also exists at base in some form; the diff captures the hardening additions.

**How to apply:** apply the diff against upstream's version of `attachment-safety.ts`.

---

## Feature 10: Container-runner enhancements

**Intent:** Mount git credentials (read-only), pass through `CLAUDE_CODE_OAUTH_TOKEN` from host `.env` to container, reset heartbeat on spawn (so first poll doesn't see a stale heartbeat from previous session).

**Files (modified — see diff):**
- `src/container-runner.ts` (`diffs/src_container-runner.ts.diff`) — git overlay mount, OAuth pass-through, heartbeat reset
- `src/container-config.ts` — schema fields for new options

**Conflict notes:** Upstream made significant changes here (container-config-to-db feature). Reapply fork's additions on top of upstream's restructured file. The `gitconfig-overlay` file at `container/gitconfig-overlay` (see `container-customizations.md`) is referenced from this module.

---

## Feature 11: Top-level wiring (index, router, session-manager, host-sweep, channels)

**Intent:** Catch-all for changes that wire features 1-10 into the main runtime loop.

**Files (modified — see diffs):**
- `src/index.ts` (`diffs/src_index.ts.diff`) — admin-host daemon startup, dashboard pusher, shutdown hooks
- `src/router.ts` (`diffs/src_router.ts.diff`) — model hashtag parsing, immediate commands (`/ping`, `/status`, `/cancel`, `/model`), channel approval routing
- `src/session-manager.ts` — heartbeat freshening, DB open functions for immediate commands
- `src/host-sweep.ts` (`diffs/src_host-sweep.ts.diff`) — recovery/sweep enhancements
- `src/host-sweep.test.ts` (`diffs/src_host-sweep.test.ts.diff`)
- `src/command-gate.ts` — immediate command dispatching
- `src/log.ts` — PID tagging restored
- `src/channels/adapter.ts` (`diffs/src_channels_adapter.ts.diff`) — small adapter interface tweaks
- `src/channels/chat-sdk-bridge.ts` (`diffs/src_channels_chat-sdk-bridge.ts.diff`) — fetch attachment URLs when `fetchData` absent

**How to apply:** apply each diff individually. These are the highest conflict-risk files; expect manual reconciliation. The diffs are reasonably scoped (each is a few KB), so reading them side-by-side with upstream's current version is feasible.

**Test files for added features:**
- `src/host-sweep-recovery.test.ts` — copy from main tree
- `src/session-manager.test.ts` — copy from main tree
- `src/command-gate.test.ts` — copy from main tree

## Validation

After applying all 11 features:
```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm exec vitest run src/db/
pnpm exec vitest run src/modules/
pnpm test
```

Expected: green across all suites. Any failure points to a feature whose diff didn't reapply cleanly — read the upstream version of the failing file and reconcile.
