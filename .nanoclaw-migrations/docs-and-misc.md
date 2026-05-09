# Docs and Miscellaneous

## docs/ — copy from main tree (user-authored design docs)

These are user-authored and have no upstream conflict:

| File | Purpose |
|------|---------|
| `docs/janine-research-agent-design.md` | Janine research agent UX/architecture |
| `docs/janine-research-agent-plan.md` | Janine implementation plan |
| `docs/vault-pipeline.md` | Cron-driven vault automation architecture |
| `docs/vault-agent-instructions.md` | Canonical vault agent CLAUDE.local.md content |
| `docs/superpowers/specs/2026-04-24-vault-watcher-design.md` | Vault-watcher design spec |
| `docs/superpowers/specs/2026-05-01-nando-host-access-design.md` | Nando host-access design |
| `docs/superpowers/plans/2026-04-24-vault-watcher.md` | Vault-watcher implementation plan |
| `docs/superpowers/plans/2026-05-01-channel-multi-agent-picker.md` | Multi-agent picker plan |
| `docs/superpowers/plans/2026-05-01-nando-host-access.md` | Nando host-access plan |

**How to apply:** copy each file from main tree to worktree as-is.

## docs/ — merge decisions

### `docs/checklist.md` — MERGE NEEDED

- Upstream **deleted** this file at some point in the 524 commits.
- Fork kept it and audited it (entries marked done as `[x]`, in-progress as `[~]`, including engage-mode ticks and host-sweep tests).

**Decision required:** keep fork's audited checklist or respect upstream's deletion.

**Recommendation:** keep. The audit captures real shipped state and is useful as an ops reference. To apply: copy fork's main-tree version into worktree (will be a "new file" relative to upstream).

### `docs/v1-vs-v2/ACTION-ITEMS.md` — MERGE NEEDED

- Upstream **deleted** this file.
- Fork kept it (last modified by `8ca9840` "merge: feat/audit-action-items").

**Decision required:** keep or drop.

**Recommendation:** keep if it's still being maintained (it is — see audit commit on 2026-05-02 in the local log). To apply: copy fork's main-tree version into worktree.

## CHANGELOG.md (root)

Upstream has a CHANGELOG.md at HEAD (v2.0.40 → v2.0.47 entries). Fork did not modify it. Take upstream's version verbatim — no fork additions.

After applying customizations, optionally append a new entry:
```markdown
## Local fork — Migration <DATE>

- Reapplied custom features per .nanoclaw-migrations/ guide
- Upstream base: <upstream-hash>
```

Do not add `[BREAKING]` entries here unless something genuinely broke for downstream users (this is a personal fork; no downstream).

## migrate-v2.sh

Already covered in `package-and-config.md`. Copy from main tree as-is.
