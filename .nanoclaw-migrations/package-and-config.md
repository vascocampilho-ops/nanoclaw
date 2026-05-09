# Package + Config Reconciliation

## package.json

**Strategy:** start with upstream's package.json, then layer fork's additions on top.

### From upstream (keep verbatim)
- `version`: `2.0.47` (was `2.0.0` at base)
- `dependencies`:
  - `@clack/core@^1.2.0` (added upstream)
  - `@onecli-sh/sdk@^0.5.0` (was `^0.3.1`)
  - Remove `@chat-adapter/telegram` if upstream dropped it
- `bin`: `{ "ncl": "bin/ncl" }` (added upstream — new CLI tool)
- Scripts: keep upstream's `ncl` script

### From fork (add on top)
- `dependencies`:
  - `@chat-adapter/discord@4.26.0`
  - `@nanoco/nanoclaw-dashboard@^0.3.0`
  - `@resend/chat-sdk-adapter@0.1.1`
- Scripts:
  - `migrate:v1-to-v2`: `tsx setup/migrate.ts`

### How to apply

1. Read upstream's `package.json` in the worktree.
2. Add the three fork dependencies in the right alphabetical position.
3. Add the `migrate:v1-to-v2` script.
4. Regenerate lockfile: `pnpm install` (this will respect `minimumReleaseAge: 4320` on new packages).

If `pnpm install` complains about pinned exclusions, check if `pnpm-workspace.yaml` `minimumReleaseAgeExclude` needs entries. Do NOT add bypasses without explicit user approval per CLAUDE.md.

## pnpm-lock.yaml

Do not copy. Regenerate with `pnpm install` after package.json is finalized.

## .gitignore

Fork added these patterns (not in upstream):
```
__pycache__/
*.pyc
.venv-scripts/
scripts/__pycache__/
scripts/**/__pycache__/
scripts/tests/.pytest_cache/
.worktrees/
```

**How to apply:** append to upstream's `.gitignore` after a `# fork additions` comment line.

## .husky/pre-commit

Upstream: single line `pnpm run format:fix`.
Fork: scoped to staged TS files in `src/`:

```sh
#!/bin/sh
# Format only staged .ts files in src/ (was: prettier --write on whole src/).
# Prevents commits from sweeping in unrelated format diffs.
STAGED_TS=$(git diff --cached --name-only --diff-filter=ACM | grep -E '^src/.*\.ts$' || true)
if [ -n "$STAGED_TS" ]; then
  echo "$STAGED_TS" | xargs pnpm exec prettier --write
  echo "$STAGED_TS" | xargs git add
fi
```

**How to apply:** if upstream's hook is unchanged from base, replace with the fork version. If upstream changed it (added new tooling), reconcile manually — preserve fork's "staged only" behavior.

## CLAUDE.md (root)

Fork added two doc index entries to the docs table:
- `docs/vault-pipeline.md` — Cron-driven Obsidian-vault automation: scripts, trigger types, mount, dedup, troubleshooting
- `docs/vault-agent-instructions.md` — Canonical source for the vault agent's CLAUDE.local.md (dispatch + flows)

**How to apply:** append both rows to the "Docs Index" table in upstream's CLAUDE.md. The upstream CLAUDE.md may otherwise have evolved significantly (524 commits' worth of changes); read the upstream version, then add only these two rows.

## migrate-v2.sh

This is fork-authored, not from upstream skill merge `96dd77c`. 160-line bash entry-point that:
- Validates v1 install root and v2 sibling
- Ensures Node ≥ 20, enables pnpm via corepack
- Runs `pnpm install --frozen-lockfile`
- Execs the TypeScript migration driver: `pnpm run migrate:v1-to-v2 -- --v1-root "$V1_ROOT"`
- Supports curl-to-bash (auto-clones v2 sibling if not present)

**How to apply:** copy `migrate-v2.sh` from main tree to worktree as-is. `chmod +x migrate-v2.sh` if necessary.
