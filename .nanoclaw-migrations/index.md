# NanoClaw Migration Guide

**Generated:** 2026-05-09
**Base (merge-base HEAD vs upstream/main):** `d2f53048f25448fabc26ffed73df7b3aa3cdaed6`
**HEAD at generation:** `1501147` (branch `main`)
**Upstream HEAD at generation:** `a843275` (upstream/main, v2.0.47)
**Drift:** 524 commits behind upstream, 102 commits ahead of base
**Tier:** 3 (complex)

This guide lets a fresh Claude session reapply this fork's customizations on a clean upstream checkout. It is the artifact produced by `/migrate-nanoclaw` Phase 1 and consumed by Phase 2.

## How to use this guide

Phase 2 of `/migrate-nanoclaw` does the following, in this order:

1. **Worktree** — `git worktree add .upgrade-worktree upstream/main --detach`
2. **Skills** — re-merge the upstream skill branches listed in `applied-skills.md`
3. **Source customizations** — apply the changes in `src-customizations.md`, `container-customizations.md` (use `diffs/*.diff` as the authoritative reference for modified files)
4. **Scripts + cron** — copy files per `scripts-and-cron.md`
5. **Docs** — apply `docs-and-misc.md`
6. **Package config** — reconcile per `package-and-config.md`, regenerate lockfile
7. **Validate** — `pnpm install --frozen-lockfile && pnpm run build && pnpm test && ./container/build.sh`

## Table of contents

| File | Scope |
|------|-------|
| [applied-skills.md](applied-skills.md) | 5 upstream skill branches to re-merge + 41 custom skills to copy as-is |
| [package-and-config.md](package-and-config.md) | package.json reconciliation, .gitignore, .husky, root CLAUDE.md |
| [src-customizations.md](src-customizations.md) | 11 host-side feature areas (admin-host, channel-approval picker, model routing, dashboard, Groq transcription, attachment safety, etc.) |
| [container-customizations.md](container-customizations.md) | 9 container-side features (complexity scoring, quiet-hours, admin-host MCP, session prefs, Ollama bridge, Claude provider hooks, formatter, Dockerfile) |
| [scripts-and-cron.md](scripts-and-cron.md) | Vault automation suite, portfolio allocators, digests, daily notes, admin CLIs |
| [docs-and-misc.md](docs-and-misc.md) | Design docs to copy, checklist/ACTION-ITEMS merge decisions, migrate-v2.sh |
| [skill-interactions.md](skill-interactions.md) | Known conflicts between applied skills |
| `diffs/` | 27 saved diffs of overlap-modified files (use as authoritative reference when reapplying) |

## Migration plan (high-level)

The order of operations is dictated by dependency graph and validation checkpoints:

1. **Skills first.** Most structural changes already in upstream/main don't conflict with skill merges. Re-merge skills before doing anything else.
2. **Package config second.** `pnpm install --frozen-lockfile` must succeed before any TypeScript will compile. Reconcile `package.json` (upstream version + new deps from fork) and regenerate lockfile.
3. **Source customizations third, in this internal order:**
   - DB layer (`src/db/*`) — schema and migrations are dependencies for everything else
   - Modules (`src/modules/*`) — admin-host, permissions/channel-approval, self-mod, mount-security
   - Top-level (`src/index.ts`, `src/router.ts`, `src/container-runner.ts`, `src/session-manager.ts`, `src/host-sweep.ts`) — these wire modules together
   - Channels and helpers (`src/channels/*`, `src/attachment-safety.ts`, `src/log.ts`, `src/dashboard-pusher.ts`)
4. **Container customizations** — independent of host order; can be done in parallel.
5. **Scripts** — independent; copy whole tree.
6. **Docs** — last; non-blocking.

**Validation checkpoints:**
- After step 2: `pnpm run build` should not fail with module-resolution errors.
- After step 3 DB layer: `pnpm exec vitest run src/db/` should pass.
- After step 3 modules: `pnpm exec vitest run src/modules/` should pass.
- After step 3 top-level: `pnpm run build && pnpm test` should pass.
- After step 4: `cd container/agent-runner && bun install && bun test && pnpm exec tsc -p container/agent-runner/tsconfig.json --noEmit` (from root)
- After step 6: full `pnpm test` + `./container/build.sh` clean.

## Risk areas

The following customizations touch files heavily changed by upstream and should be reviewed file-by-file using the saved diffs:

- `src/router.ts` — both fork (immediate commands, model routing, channel approval flow) and upstream (a2a routing, command handling) made substantial changes
- `src/index.ts` — both touched startup wiring; admin-host daemon registration must be added back on top of upstream's new wiring
- `src/container-runner.ts` — fork added git credentials mounting + OAuth pass-through; upstream changed container-config-to-db
- `src/modules/permissions/channel-approval.ts` — fork added multi-agent picker; upstream may have changed approval flow
- `container/agent-runner/src/poll-loop.ts` — both made structural changes; highest conflict risk in container

## Rollback

If the upgrade fails, restore from the backup tag created by Phase 2's safety net (see `git tag --list 'pre-migrate-*'`).

## Excluded from this guide

- `data.v1-backup/` (386 files, 40k lines — user data backup, not code)
- `groups/` (283 files, 10k lines — per-group runtime state)
- `data/`, `store/`, `.env` — runtime state and secrets
- Auto-commits with messages matching `auto: YYYY-MM-DD_HH:MM` — these are scheduled snapshots, not customizations

## Source of truth

When this guide and the actual code disagree, the saved diffs in `diffs/` are authoritative. The narrative in the per-section markdown files is interpretation; the diffs are evidence.
