# Applied Skills

## Upstream skill branches to re-merge

These are merged into the worktree during Phase 2 step 2.4 with `git merge upstream/skill/<name> --no-edit`. Verify each branch still exists upstream first (`git branch -r --list 'upstream/skill/*'`).

| Skill | Branch | Local merge commit | Date | Notes |
|-------|--------|-------------------|------|-------|
| `add-compact` | `upstream/skill/compact` | `b86bf8d` | 2026-04-24 | Manual `/compact` command. Bundled with Telegram-related skill carry-over in this commit. |
| `add-emacs` | `upstream/skill/emacs` | (no explicit merge) | — | Files copied/installed without a `Merge branch` commit. Re-merge via `git merge upstream/skill/emacs --no-edit`. |
| `add-ollama-tool` | `upstream/skill/ollama-tool` | (no explicit merge) | — | Same as above. |
| `migrate-from-openclaw` | `upstream/skill/migrate-from-openclaw` | (no explicit merge) | — | Same as above. |
| `migrate-nanoclaw` | `upstream/skill/migrate-nanoclaw` | (no explicit merge) | — | Same as above (this is the skill running right now). |
| `migrate-v1-to-v2` | `upstream/migrate/v1-to-v2` | `96dd77c` | 2026-04-22 | Provides `setup/migrate.ts` + 5 submodules + `migrate-v2.sh`. |

**Skill branches available upstream but NOT applied (deliberately skipped):** `a2a-return-path`, `apple-container`, `channel-formatting`, `native-credential-proxy`, `qmd`, `setup-dynamic-context`, `wiki`. Do not merge these unless adding a new feature.

## Custom skills to copy as-is

These are not on upstream skill branches — they live in `.claude/skills/` on the fork's main tree and are copied wholesale into the worktree during Phase 2.

**Channel adapters (15):**
`add-dashboard`, `add-discord`, `add-gchat`, `add-github`, `add-imessage`, `add-linear`, `add-matrix`, `add-resend`, `add-slack`, `add-teams`, `add-telegram`, `add-webex`, `add-wechat`, `add-whatsapp`, `add-whatsapp-cloud`

**Providers and model routing (4):**
`add-ollama-provider`, `add-opencode`, `add-parallel`, `x-integration`

**Agent utilities (5):**
`add-karpathy-llm-wiki`, `add-macos-statusbar`, `add-vercel`, `claw`, `convert-to-apple-container`

**Setup and operational (12):**
`customize`, `debug`, `get-qodo-rules`, `init-first-agent`, `init-onecli`, `manage-channels`, `manage-mounts`, `new-setup`, `qodo-pr-resolver`, `setup`, `update-nanoclaw`, `update-skills`

**Advanced features (4):**
`nanoclaw-autonomous-compaction`, `research`, `use-native-credential-proxy`, `add-reactions`

## How to apply

```bash
# In the worktree (Phase 2):
WORKTREE="$PROJECT_ROOT/.upgrade-worktree"

# Step A: re-merge upstream skill branches
cd "$WORKTREE"
git merge upstream/skill/compact --no-edit
git merge upstream/skill/emacs --no-edit
git merge upstream/skill/ollama-tool --no-edit
git merge upstream/skill/migrate-from-openclaw --no-edit
git merge upstream/skill/migrate-nanoclaw --no-edit
git merge upstream/migrate/v1-to-v2 --no-edit

# Step B: copy custom skills wholesale from main tree
cp -R "$PROJECT_ROOT/.claude/skills/" "$WORKTREE/.claude/skills/"
```

## Verification

After applying, confirm `.claude/skills/` matches main tree:
```bash
diff -rq "$PROJECT_ROOT/.claude/skills/" "$WORKTREE/.claude/skills/" | head
```
Expected output: nothing (full match).
