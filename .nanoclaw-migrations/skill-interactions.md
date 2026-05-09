# Skill Interactions

Known conflicts and ordering constraints between applied skills and customizations. Read this BEFORE merging skill branches in Phase 2 step 2.4.

## Custom skills that depend on host-side customizations

These custom skills (in `.claude/skills/`) require host-side code that's also in the migration:

- **`/add-discord`** depends on `@chat-adapter/discord@4.26.0` in `package.json` and the Discord adapter code (`src/channels/discord.ts` — copy from main tree). The skill walks the user through configuring the bot but the adapter must already be wired.
- **`/add-dashboard`** depends on `@nanoco/nanoclaw-dashboard@^0.3.0` and `src/dashboard-pusher.ts`. Skill toggles it on; the code must be present.
- **`/add-resend`** depends on `@resend/chat-sdk-adapter@0.1.1`.
- **`/claw`** is a wrapper for `scripts/claw`. Skill copies symlink instructions; the script must be present in `scripts/`.
- **`/research`** writes results into the vault at the path configured in `vault-pipeline.md`. Skill assumes the vault automation suite is configured.
- **`/init-onecli`** — assumes OneCLI is the credential gateway. Skill flow may interact with `.env` migration.

## Skill carry-over commit (`b86bf8d`)

The `b86bf8d` commit merged `upstream/skill/compact` plus 11 telegram-related files (telegram adapter + tests + skill metadata for compact, reactions, autonomous-compaction, research). This commit is ALSO when the Telegram adapter landed in the fork.

**Implication:** when re-merging `upstream/skill/compact` in the worktree, only the `/add-compact` skill files come along. The Telegram adapter (`src/channels/telegram.ts` + tests) is NOT on `upstream/skill/compact` — it must be installed separately by re-running the `/add-telegram` skill (or by copying `src/channels/telegram.ts`, `telegram-pairing.ts`, and the markdown sanitize files from main tree).

Apply order:
1. Re-merge `upstream/skill/compact` first.
2. Then either re-run `/add-telegram` skill against the worktree (if the upstream `channels` branch still has Telegram on it), or copy the telegram files from main tree directly.

## V1→V2 migration skill (`96dd77c`)

The `96dd77c` commit merged `upstream/migrate/v1-to-v2`. It provides:
- `setup/migrate.ts` + 5 submodules
- `package.json` script `migrate:v1-to-v2`
- `migrate-v2.sh`

**Implication:** re-merging this branch reproduces the migration toolchain. No fork-specific overlay.

## Slash command and feature interactions

- `/model` (passthrough command in `formatter.ts`) writes to `session_preferences` table via the host-side `setSessionPreference`. Container-side reader (`session-prefs.ts`) MUST be in place before this command works end-to-end.
- `/newsession` is also passthrough; its behavior is defined in CLAUDE.local.md per-group. Container code does not implement it directly.
- Channel-approval picker uses migration 013's `render_meta` column. If migration 013 doesn't run (e.g., schema mismatch), the picker will fail silently or with "missing column" errors.

## Dependency graph

Recommended apply order, with dependencies arrowed:

```
  package.json reconciliation
        ↓
  pnpm install (lockfile regen)
        ↓
  DB migrations (013-channel-approval-render-meta)
        ↓
  Modules (admin-host, permissions, self-mod)
        ↓
  Top-level wiring (index.ts, router.ts, etc.)
        ↓
  Container customizations  (parallel branch — independent)
        ↓
  Skill re-merges  ─────────  Custom skill copy
        ↓                            ↓
  Scripts copy + cron install
        ↓
  Build + test validation
```

Skill re-merges and custom skill copies can happen at any time after the worktree exists, as long as they happen before validation.

## Known footguns

- **Migration numbering:** ensure `013-channel-approval-render-meta` is renumbered if upstream added migrations beyond 012. Check `src/db/migrations/index.ts` upstream HEAD.
- **`pnpm-lock.yaml`:** fork's lockfile is stale. Always regenerate after package.json reconciliation.
- **`bun.lock`:** if `container/agent-runner/package.json` has new deps from the fork, `bun install` must run in the container subdir to update `bun.lock`.
- **`session_preferences` table:** legacy v2.0 session DBs lack this table. The reader in `session-prefs.ts` handles this gracefully (returns undefined), but the host-side writer must NOT crash on missing tables either.
- **PreCompact event name:** if upstream renamed `result` → `compacted` in compaction events (per sub-agent's analysis), the fork's PreCompact hook may reference the old name. Verify against upstream's current SDK.
