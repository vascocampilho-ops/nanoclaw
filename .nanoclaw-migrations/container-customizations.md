# Container-Side (`container/`) Customizations

9 feature areas. ~22 files changed. The 9 files in `diffs/container_*.diff` are authoritative for modified-file changes.

The container is a **separate package tree** (Bun, not pnpm). When editing `container/agent-runner/`, run `cd container/agent-runner && bun install` after changes — do not run `pnpm install` there.

---

## Feature 1: Batch complexity scoring with auto-escalation

**Intent:** Heuristic that scores incoming message batches by keyword (decision/strategy/data terms), length, and question count. When score exceeds a threshold, escalates from a base model (e.g., Haiku) to a stronger one (e.g., Sonnet).

**Files (added — copy from main tree):**
- `container/agent-runner/src/complexity.ts`
- `container/agent-runner/src/complexity.test.ts`

**Files (modified — see diffs):**
- `container/agent-runner/src/poll-loop.ts` (`diffs/container_agent-runner_src_poll-loop.ts.diff`) — calls `scoreComplexity` and overrides model if `autoEscalate.threshold` is exceeded
- `container/agent-runner/src/config.ts` — adds optional `autoEscalate?: { to: string; threshold?: number }` to `RunnerConfig`

**How to apply:**
1. Copy `complexity.ts` + test from main tree.
2. Apply `poll-loop.ts.diff`.
3. In `config.ts`, add the `autoEscalate` field to `RunnerConfig` interface.

**Configuration:** set in per-group `container.json`:
```json
{
  "model": "claude-haiku-4-5-20251001",
  "autoEscalate": { "to": "claude-sonnet-4-6", "threshold": 5 }
}
```

**Conflict notes:** `poll-loop.ts` is also touched by upstream. This is the highest conflict-risk container file. Use the diff carefully.

---

## Feature 2: Quiet-hours scheduling guard

**Intent:** When `schedule_task` MCP tool is called with a `quietHours` argument, if the target time falls inside the quiet window, defer to the end of the window. Supports IANA timezones and wrap-around midnight.

**Files (added):**
- `container/agent-runner/src/quiet-hours.ts`
- `container/agent-runner/src/quiet-hours.test.ts`

**Files (modified — see diff):**
- `container/agent-runner/src/mcp-tools/scheduling.ts` (`diffs/container_agent-runner_src_mcp-tools_scheduling.ts.diff`) — calls `validateQuietHours` + `applyQuietHours` before writing the task

**How to apply:**
1. Copy `quiet-hours.ts` + test.
2. Apply scheduling.ts diff.

**Schema in tool input:** `quietHours?: { start: number; end: number; tz: string; policy: 'defer' }`. Currently only `policy: 'defer'` is supported. Recurring crons are NOT deferred per-fire (v2 work).

---

## Feature 3: Admin-Host MCP tools (container-side)

**Intent:** Container-side MCP tools that talk to the host-side admin daemon over a Unix socket. Three tools: `manage_cron`, `systemctl_user`, `journalctl_user`.

**Files (added):**
- `container/agent-runner/src/mcp-tools/admin-host.ts`
- `container/agent-runner/src/mcp-tools/admin-host.test.ts`

**Files (modified):**
- `container/agent-runner/src/mcp-tools/index.ts` — adds `import './admin-host.js'` (side-effect registration)

**How to apply:**
1. Copy `admin-host.ts` + test from main tree.
2. Add the import to `mcp-tools/index.ts`.

**Socket path:** `/workspace/extra/admin/admin.sock` (host mounts `data/admin-host/` to this path for groups that need admin access).

**Approval flow:** write operations (`cron.write`, `systemctl.start/stop/restart`) get a `{pending: true, approval_id}` ACK first, then a `{ok: true|false}` after the host-side approver acts. Read operations are immediate.

**Conditional registration:** the tools self-register only if the socket file exists at startup. Groups that don't have the mount won't see the tools.

**Host-side counterpart:** see `src-customizations.md` Feature 2.

---

## Feature 4: Session preferences table (sticky model)

**Intent:** Persist a user-set model preference (via `/model <name>`) across message batches in a session. The preference is set host-side, read container-side.

**Files (added):**
- `container/agent-runner/src/db/session-prefs.ts` — reader for `session_preferences` table
- `container/agent-runner/src/db/session-prefs.test.ts`

**Files (modified — see diffs):**
- `container/agent-runner/src/db/connection.ts` (`diffs/container_agent-runner_src_db_connection.ts.diff`) — adds `session_preferences` table to `initTestSessionDb`
- `container/agent-runner/src/db/messages-in.ts` (`diffs/container_agent-runner_src_db_messages-in.ts.diff`) — adds `model_override` column to `MessageInRow`

**How to apply:**
1. Copy `session-prefs.ts` + test.
2. Apply both diffs.

**Backward compat:** `getSessionPreference` catches `no such table: session_preferences` and returns undefined, so legacy v2.0 session DBs without the table don't crash.

**Host-side counterpart:** session-db.ts `setSessionPreference` (see `src-customizations.md` Feature 1).

---

## Feature 5: Per-message model override resolution

**Intent:** Container-side priority resolver for model selection.

**Precedence (highest → lowest):**
1. Per-message `model_override` column (set by host hashtag parsing)
2. Sticky session preference (from `session_preferences` table)
3. Auto-escalate result (Feature 1 above)
4. Provider default

**Files (modified — see diff):**
- `container/agent-runner/src/poll-loop.ts` (already covered in Feature 1's diff) — the `resolveStickyModel` function and call site

**How to apply:** included in the poll-loop.ts diff.

---

## Feature 6: Ollama MCP stdio bridge

**Intent:** Exposes local Ollama models (and Ollama Cloud) as MCP tools. Cheap/fast queries (summarization, translation, classification) without hitting Anthropic API.

**Files (added):**
- `container/agent-runner/src/ollama-mcp-stdio.ts` — standalone MCP server, runs as subprocess via `container.json`

**Tools registered:**
- `ollama_list_models` — list installed models
- `ollama_generate(model, prompt, [system])` — send prompt, return response
- (admin-only, gated by `OLLAMA_ADMIN_TOOLS=true`):
  - `ollama_pull_model(model)`, `ollama_delete_model(model)`, `ollama_show_model(model)`, `ollama_list_running()`

**Wiring** (in per-group `container.json`):
```json
{
  "mcpServers": {
    "ollama": {
      "command": "bun",
      "args": ["run", "src/ollama-mcp-stdio.ts"],
      "env": {
        "OLLAMA_HOST": "http://host.docker.internal:11434",
        "OLLAMA_ADMIN_TOOLS": "true"
      }
    }
  }
}
```

**Status file:** `/workspace/agent/.ollama_status.json` — best-effort telemetry, atomic-rename on each call. Override path with `OLLAMA_STATUS_FILE`.

**How to apply:** copy `ollama-mcp-stdio.ts` from main tree. Wiring is per-group config, not host-wide.

---

## Feature 7: Claude provider hooks (PreCompact, tool-in-flight, auto-compact window)

**Intent:** Adds hooks to the Claude SDK provider for transcript archiving, tool-in-flight tracking, and auto-compact window tuning by model.

**Files (modified — see diffs):**
- `container/agent-runner/src/providers/claude.ts` (`diffs/container_agent-runner_src_providers_claude.ts.diff`) — PreCompact hook, PreToolUse/PostToolUse hooks, autoCompactWindow
- `container/agent-runner/src/providers/types.ts` (`diffs/container_agent-runner_src_providers_types.ts.diff`) — adds `compactWindow?: number` to ProviderOptions

**How to apply:**
1. Apply both diffs.
2. Verify `PreCompact` hook is invoked on SDK compaction events. Transcripts are archived to `/workspace/agent/conversations/{date}-{summary}.md`.
3. Auto-compact window defaults: Opus → 800k tokens, others → 165k tokens. Override via `compactWindow` in `container.json`.

**Conflict notes:** Upstream may have changed compaction event handling (event name `result` → `compacted` per the sub-agent's findings). Reconcile carefully.

---

## Feature 8: Formatter — slash command categorization

**Intent:** Splits slash commands into categories so each provider can handle them appropriately.

- `admin` (SDK-native): `/remote-control`, `/clear`, `/compact`, `/context`, `/cost`, `/files` — sent raw to SDK
- `filtered`: `/help`, `/login`, `/logout`, `/doctor`, `/config`, `/start` — XML-wrapped for agent
- `passthrough` (agent-handled via CLAUDE.local.md): `/model`, `/newsession`, etc. — XML-wrapped
- `none`: not a command — normal formatting

**Files (modified — see diff):**
- `container/agent-runner/src/formatter.ts` (`diffs/container_agent-runner_src_formatter.ts.diff`)

**How to apply:** apply the diff. Provider abstraction (`provider.supportsNativeSlashCommands`) routes admin commands appropriately.

---

## Feature 9: Dockerfile additions

**Intent:** Build pinning, additional CLIs (vercel, agent-browser, claude-code), git config overlay, system packages.

**Files (modified — see diff):**
- `container/Dockerfile` (`diffs/container_Dockerfile.diff`)

**Files (added):**
- `container/gitconfig-overlay` — read-only git config helper for credential isolation

**Pinned ARGs (verify these are still appropriate):**
- `CLAUDE_CODE_VERSION=2.1.116`
- `BUN_VERSION=1.3.12`
- `AGENT_BROWSER_VERSION=latest` (consider pinning)
- `VERCEL_VERSION=latest` (consider pinning)

**System packages added (apt):** chromium, ffmpeg, python3, python3-venv, tini.

**CJK fonts:** controlled by `INSTALL_CJK_FONTS` build arg (read from host `.env` by `container/build.sh`). Default off.

**How to apply:**
1. Apply Dockerfile diff. Reconcile any version pinning differences with upstream.
2. Copy `container/gitconfig-overlay` from main tree.

**Conflict notes:** Upstream changed pnpm version management and Vercel pinning. Use the version that's appropriate for current environment; don't blindly accept either side.

---

## Container-runtime gotchas (from CLAUDE.md)

When applying these changes:

- After touching `container/agent-runner/package.json`, run `cd container/agent-runner && bun install` and commit `bun.lock`. Do NOT use `pnpm install` here.
- `journal_mode=DELETE` in `container/agent-runner/src/db/connection.ts` is **load-bearing** for cross-mount visibility. Do not change.
- New SQL inserts must use `$name` style (`bun:sqlite` does not strip the `$` prefix the way `better-sqlite3` does).
- Tests use `bun:test`, not `vitest`. Vitest can't load `bun:sqlite`.

## Validation

After applying all 9 features:
```bash
cd container/agent-runner
bun install
bun test
cd ../..
pnpm exec tsc -p container/agent-runner/tsconfig.json --noEmit
./container/build.sh
```

Expected: clean build, all bun tests pass, image rebuilds successfully.
