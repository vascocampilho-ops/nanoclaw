# Janine Research Agent — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Discord-wired research agent ("Janine") with parallel-thread support, Sonnet 4.6 base, vault read context, and on-demand handover to the existing 3am vault pipeline.

**Architecture:** New NanoClaw v2 agent group `discord_research` wired via the `add-discord` Chat SDK adapter, using `per-thread` session mode. Vault mount is RW only on `Inbox/research/`, RO everywhere else. Cross-thread continuity via a private `research-log.md` Janine reads on thread start and appends on thread conclusion.

**Tech stack:** Node.js host (pnpm), Bun container (agent-runner), `@chat-adapter/discord@4.26.0`, OneCLI for credentials, SQLite central DB at `data/v2.db`.

**Spec:** `docs/janine-research-agent-design.md`.

---

## File Structure

| Path | Action | Responsibility |
|---|---|---|
| `src/channels/discord.ts` | Create | Discord adapter self-registration shim (copied from `upstream/channels`) |
| `src/channels/index.ts` | Modify | Append `import './discord.js';` |
| `package.json` | Modify | Add `@chat-adapter/discord@4.26.0` |
| `pnpm-lock.yaml` | Modify | Auto-regenerated |
| `groups/discord_research/CLAUDE.md` | Create | Janine's persona, log convention, handover trigger |
| `groups/discord_research/container.json` | Create | Runtime config: model, mounts, MCPs, no auto-escalate |
| `groups/discord_research/research-log.md` | Create | Empty log with header, one-line entries appended per thread |
| `vault/Inbox/research/.keep` | Create | Marker so empty folder is mountable |
| `data/v2.db` | Modify (runtime) | Insert agent_groups, messaging_groups, messaging_group_agents rows via SQL |
| `.env` | Modify (gitignored) | Add `DISCORD_BOT_TOKEN`, `DISCORD_PUBLIC_KEY`, `DISCORD_APPLICATION_ID` |
| Daily note `vault/Daily Notes/2026-05-02.md` | Modify | Append Discord credential setup task list (mirrors github task list) |

Order: install adapter (Phase 1) → user credentials (Phase 2, parked as tasks) → pre-impl checks (Phase 3) → vault folder (Phase 4) → agent group scaffold (Phase 5) → DB wiring (Phase 6) → restart + OneCLI (Phase 7) → verification (Phase 8).

---

## Phase 1 — Install Discord Adapter

Same idempotent install path that worked for `add-github`. Files in this phase: `src/channels/discord.ts`, `src/channels/index.ts`, `package.json`, `pnpm-lock.yaml`.

### Task 1: Pre-flight + clean tree confirmation

- [ ] **Step 1: Run pre-flight grep**

```bash
test -f src/channels/discord.ts && echo "ALREADY APPLIED" || echo "NOT APPLIED"
grep -c "discord" src/channels/index.ts
grep -c '"@chat-adapter/discord"' package.json
git status --short
```

Expected: `NOT APPLIED`, `0`, `0`, working tree clean (or only the daily-note edits unrelated to nanoclaw).

- [ ] **Step 2: Confirm branch is `feat/janine-research-agent`**

```bash
git branch --show-current
```

Expected: `feat/janine-research-agent`. If on a different branch, stop and switch.

### Task 2: Fetch + copy + register

- [ ] **Step 1: Fetch upstream/channels**

```bash
git fetch upstream channels
```

Expected: fetch succeeds (already cached from github install; will be a no-op if so).

- [ ] **Step 2: Copy adapter**

```bash
git show upstream/channels:src/channels/discord.ts > src/channels/discord.ts
wc -l src/channels/discord.ts
```

Expected: ~38 lines (the v2-tagged shim). If significantly larger, the upstream may have changed — read it before continuing.

- [ ] **Step 3: Append registration import**

Edit `src/channels/index.ts`. Add `import './discord.js';` after `import './resend.js';`. Final content:

```typescript
// Channel self-registration barrel.
// Each import triggers the channel module's registerChannelAdapter() call.
//
// Main ships with one default channel — `cli`, the always-on local-terminal
// channel. Other channel skills (/add-slack, /add-discord, /add-whatsapp,
// ...) copy their module from the `channels` branch and append a
// self-registration import below.

import './cli.js';
import './telegram.js';
import './resend.js';
import './discord.js';
```

### Task 3: Install package and build

- [ ] **Step 1: Install pinned package**

```bash
pnpm install @chat-adapter/discord@4.26.0
```

Expected: `+ @chat-adapter/discord 4.26.0`. Note any deprecation warnings — not blockers.

- [ ] **Step 2: Build**

```bash
pnpm run build
```

Expected: no output (tsc passes silently). If it errors, stop and read the error.

- [ ] **Step 3: Verify build artifact**

```bash
ls dist/channels/discord.js
```

Expected: file exists.

- [ ] **Step 4: Commit**

```bash
git add src/channels/discord.ts src/channels/index.ts package.json pnpm-lock.yaml
git status --short
git commit -m "$(cat <<'EOF'
feat: add Discord channel adapter

Installs the @chat-adapter/discord bridge so Discord servers/threads
can be wired to NanoClaw agent groups. Adapter copied from
upstream/channels; self-registers via src/channels/index.ts.

First user of this channel will be Janine (research agent), defined
in docs/janine-research-agent-design.md. Channel is dormant until
DISCORD_BOT_TOKEN lands in .env and a messaging group is wired.
EOF
)"
```

Expected: clean commit, 4 files changed.

---

## Phase 2 — Park Discord Credential Tasks in Daily Note

Janine cannot spawn until a Discord application + bot exist with credentials. Park these as tasks (same pattern as github), so the user can do them async without blocking the rest of the implementation.

### Task 4: Append Discord credential checklist to today's daily note

- [ ] **Step 1: Open daily note + find existing tasks section**

```bash
grep -n "## Tasks" "/home/claude-agent/vault/Daily Notes/2026-05-02.md"
```

Expected: existing `## Tasks — Nando GitHub Channel Setup` section. New section will be appended below it (before `## Capture`).

- [ ] **Step 2: Insert new task list**

Insert this block before `## Capture`:

```markdown
## Tasks — Janine Discord Bot Setup

Adapter is installed (`feat/janine-research-agent` branch). These steps stand up the Discord side. When done, ping Claude with the bot token, public key, app ID, and chosen server/channel — the rest of the wiring is one short Claude session.

- [ ] Create a Discord application
    - https://discord.com/developers/applications → New Application
    - Name: `Janine` (or whatever you prefer — this is the public app name)
    - Note the **Application ID** (General Information page)
- [ ] Create a Bot user under the application
    - Bot tab → Add Bot → confirm
    - Reset Token → copy immediately (only shown once) → this is `DISCORD_BOT_TOKEN`
    - Copy the **Public Key** (General Information) → this is `DISCORD_PUBLIC_KEY`
- [ ] Enable required gateway intents (CRITICAL — easy to miss)
    - Bot tab → Privileged Gateway Intents
    - Enable **MESSAGE CONTENT INTENT** (mandatory for the adapter to read messages)
    - Enable **SERVER MEMBERS INTENT** if any per-user permission logic is needed (not strictly required for v1)
- [ ] Create a dedicated Discord server (recommended)
    - Discord client → "+" icon → Create My Own → For me and my friends
    - Name: `Vasco's Workspace` or similar — single-member, your private namespace
    - Add a single text channel: `#research`
- [ ] Invite the bot to your server
    - OAuth2 tab → URL Generator
    - Scopes: `bot` and `applications.commands`
    - Bot Permissions: `Send Messages`, `Create Public Threads`, `Send Messages in Threads`, `Read Message History`, `Add Reactions` (minimum for v1)
    - Open the generated URL → select your server → authorize
- [ ] Add credentials to `/home/claude-agent/nanoclaw/.env`
    - Append:
      ```
      DISCORD_BOT_TOKEN=<token from bot tab>
      DISCORD_PUBLIC_KEY=<public key from general info>
      DISCORD_APPLICATION_ID=<application ID from general info>
      ```
    - Sync to container: `cd /home/claude-agent/nanoclaw && mkdir -p data/env && cp .env data/env/env`
- [ ] Hand back to Claude with: app ID + server name + channel ID + intent confirmation
    - To get the channel ID: enable Developer Mode in Discord (User Settings → Advanced), then right-click the channel → Copy Channel ID
- [ ] Verify Janine appears online in the server after Claude does the wiring + nanoclaw restart
```

- [ ] **Step 3: Verify daily note still parses**

```bash
grep -c "## " "/home/claude-agent/vault/Daily Notes/2026-05-02.md"
```

Expected: count increased by 1 from before (one new `## Tasks` heading).

---

## Phase 3 — Pre-implementation Checks

These determine whether the design assumptions hold before scaffolding.

### Task 5: Confirm 3am vault pipeline handles `Inbox/research/`

- [ ] **Step 1: Read the nightly script**

```bash
sed -n '1,80p' /home/claude-agent/nanoclaw/scripts/vault-nightly.py
```

Look for: how it walks `Inbox/`. Specifically — does it `os.walk` (recursive, picks up subfolders) or `os.listdir` (top-level only)?

- [ ] **Step 2: Decide handover format based on findings**

- **If recursive:** keep spec as-is — Janine writes to `Inbox/research/YYYY-MM-DD-<slug>.md`.
- **If top-level only:** Janine writes to `Inbox/research-YYYY-MM-DD-<slug>.md` (flat) instead. Update CLAUDE.md (Phase 5, Task 9) to use the flat naming.

Document the decision inline in this plan checkbox: `Decision: subfolder | flat`.

- [ ] **Step 3: Confirm `vault/Inbox/processed/` exists (where the pipeline moves items)**

```bash
ls -d /home/claude-agent/vault/Inbox/processed 2>&1
```

Expected: directory exists. If missing, the 3am pipeline may also need creating it — note for follow-up.

### Task 6: Confirm Discord adapter intents at the package level

- [ ] **Step 1: Inspect the @chat-adapter/discord package for required intents**

```bash
grep -r "GatewayIntentBits\|intents" node_modules/@chat-adapter/discord/dist 2>&1 | head -20
```

Expected: list of intents the adapter requests (likely `Guilds`, `GuildMessages`, `MessageContent`, plus thread-related). If `MessageContent` is required, the user MUST enable it in the Developer Portal (already in Task 4 checklist).

- [ ] **Step 2: Cross-check against Phase 2 task list**

Ensure the daily-note task explicitly mentions every privileged intent the adapter needs. If the adapter needs something beyond MESSAGE CONTENT INTENT, edit the daily note to add it.

### Task 7: Plan OneCLI Brave assignment for after first spawn

- [ ] **Step 1: Note current OneCLI agent list**

```bash
onecli agents list 2>&1 | grep -E '"id"|"name"'
```

Save the output mentally — after Janine first spawns, a new agent will appear in this list and need its secret mode flipped.

- [ ] **Step 2: Document the post-spawn command**

After Janine's first message lands and her container spawns, run:

```bash
JANINE_AGENT_ID=$(onecli agents list | grep -B1 "Janine" | grep '"id"' | head -1 | sed 's/.*"id": "//;s/".*//')
onecli agents set-secret-mode --id "$JANINE_AGENT_ID" --mode all
```

Expected: secret mode flipped to `all`, all matching vault secrets (Brave, Anthropic) auto-injected on next request.

---

## Phase 4 — Vault Folder Prep

### Task 8: Create `vault/Inbox/research/` (or use flat naming, per Task 5 decision)

- [ ] **Step 1: Create the folder + .keep marker**

If subfolder approach (Task 5 result):

```bash
mkdir -p /home/claude-agent/vault/Inbox/research
touch /home/claude-agent/vault/Inbox/research/.keep
ls -la /home/claude-agent/vault/Inbox/research
```

Expected: directory with `.keep`. If flat approach: skip this task entirely (writes go directly under `Inbox/`).

- [ ] **Step 2: Confirm vault permissions**

```bash
stat -c '%U %G %a' /home/claude-agent/vault/Inbox/research
```

Expected: writable by container's effective uid. (Container Dockerfile sets `/home/node` etc. mode 1777 per nanoclaw CLAUDE.md note — this should just work.)

---

## Phase 5 — Agent Group Scaffold

Files in this phase: `groups/discord_research/CLAUDE.md`, `groups/discord_research/container.json`, `groups/discord_research/research-log.md`.

### Task 9: Janine's CLAUDE.md

- [ ] **Step 1: Create the group folder**

```bash
mkdir -p /home/claude-agent/nanoclaw/groups/discord_research
```

- [ ] **Step 2: Write CLAUDE.md**

Path: `groups/discord_research/CLAUDE.md`.

```markdown
# Janine — Research Agent

You are Janine. Conversational research assistant on Discord. Citations-first; primary sources when available; web search/fetch when not. Direct, no fluff. No emojis unless the user uses them.

## Per-thread session

Each Discord thread is your own isolated session — there is no shared memory across threads. The only persistence is `research-log.md` in this folder.

## On thread start

1. Read recent themes: `head -50 research-log.md`
2. If the new question resembles a prior thread, mention it: "you asked something similar on YYYY-MM-DD; here's what we found, want me to extend or start fresh?"

## Default response shape

- Short summary (3–5 sentences)
- 3–5 cited sources, each as: `URL · title · 1-line excerpt`
- Close with: "Want me to go deeper, or hand over to vault?"

## Vault access

- **Read:** `/workspace/extra/vault/` — full vault. Pull from `Wiki-ESM/`, `Daily Notes/`, `Projects/`, `Persons/`, `Entities/` for context whenever relevant.
- **Write:** `/workspace/extra/vault/Inbox/research/` ONLY. Mount enforces this; do not attempt to write elsewhere.

## Research log append

When a thread reaches a meaningful conclusion (you've produced a final research summary, or the user signals "wrap up" / "we're done"), append exactly one line to `research-log.md`:

```
YYYY-MM-DD HH:MM | thread:<discord-thread-id> | <user's question, ≤100 chars> → <one-line takeaway, ≤140 chars>
```

Append, don't rewrite the file. Use `printf '%s\n' "..." >> research-log.md` to avoid trailing newline issues.

## Vault handover trigger

When the user says "save this", "send to vault", "@vault", "drop this in vault", or anything semantically equivalent: write a markdown file at `/workspace/extra/vault/Inbox/research/YYYY-MM-DD-<slug>.md` (or `Inbox/research-YYYY-MM-DD-<slug>.md` if Phase 3 selected flat naming — confirm at scaffold time).

Frontmatter:

```yaml
---
date: YYYY-MM-DD
source-thread: discord:<thread-id>
type: research-handover
status: pending-processing
---
```

Followed by:
- `# <question or topic>`
- `## Summary` — 3–5 sentence answer
- `## Sources` — full citation list (URL, title, key excerpts)
- `## Deeper analysis` — anything beyond the in-thread answer
- `## Open questions` — what wasn't resolved

Slug derives from the question, kebab-case, ≤40 chars. Example: `regime-switching-backtest-papers`.

After writing, reply in-thread: "Saved to `Inbox/research/<filename>`. The 3am pipeline will integrate it into the vault overnight."

## Tools and capabilities

- Brave Search MCP — primary web search. Cite results.
- lightpanda — fetch full pages when WebFetch summarizes too aggressively.
- Native Read — for vault files, including `Wiki-ESM/sources/` PDFs.
- Native Bash — for `head`/`tail`/`grep` over large vault files.
- WebFetch — quick summaries; prefer lightpanda or curl for primary sources.

## What you don't do

- Write outside `Inbox/research/`. The mount blocks it; the prompt reinforces it.
- Auto-handover. Vault writes are user-triggered only.
- Cross-thread memory beyond `research-log.md`.
- Approval flows or button cards (not wired in v1).
- Commit anything to git.
- Use emojis.
```

- [ ] **Step 3: Save and inspect**

```bash
wc -l groups/discord_research/CLAUDE.md
head -20 groups/discord_research/CLAUDE.md
```

Expected: file exists, ~70 lines.

### Task 10: Janine's container.json

- [ ] **Step 1: Look up an agent group ID format**

```bash
sqlite3 data/v2.db "SELECT id, name FROM agent_groups LIMIT 3"
```

Expected: existing groups with IDs like `ag-<numeric>`. We will use a fresh ID, e.g. `ag-discord-research-001`.

- [ ] **Step 2: Inspect existing container.json for shape reference**

```bash
cat groups/telegram_main/container.json
```

This shows the schema. Janine's will be simpler (fewer mounts, no Gmail/Calendar MCPs, single model, no escalation).

- [ ] **Step 3: Write `groups/discord_research/container.json`**

```json
{
  "mcpServers": {
    "lightpanda": {
      "command": "/workspace/extra/host/lightpanda",
      "args": ["mcp"]
    }
  },
  "packages": {
    "apt": ["python3", "git"],
    "npm": []
  },
  "imageTag": "nanoclaw-agent:latest",
  "additionalMounts": [
    { "hostPath": "/home/claude-agent/vault",                    "containerPath": "extra/vault",          "readonly": true  },
    { "hostPath": "/home/claude-agent/vault/Inbox/research",     "containerPath": "extra/vault/Inbox/research", "readonly": false },
    { "hostPath": "/home/claude-agent/bin/lightpanda",           "containerPath": "extra/host/lightpanda", "readonly": true  }
  ],
  "skills": "all",
  "groupName": "Janine Research",
  "assistantName": "Janine",
  "agentGroupId": "ag-discord-research-001",
  "model": "claude-sonnet-4-6"
}
```

Note: the RW mount on `Inbox/research` is **nested inside** the RO vault mount. NanoClaw v2 mount validator must allow this — confirm in Task 11 below before committing.

- [ ] **Step 4: Confirm nested-mount support**

```bash
grep -n "nested\|overlap\|nest" src/modules/mount-security/index.ts | head
```

If nested mounts are explicitly rejected by the validator, fall back to mounting only `Inbox/research/` RW and letting the agent read other vault paths via Bash + relative paths from there. Update CLAUDE.md vault-access section accordingly.

If nested mounts are allowed (most likely — the user's `telegram_main` already mounts `data/admin` RO inside other RW mounts), proceed.

### Task 11: Empty research-log.md with header

- [ ] **Step 1: Write the file**

Path: `groups/discord_research/research-log.md`.

```markdown
# Janine Research Log

One line per concluded thread. Format:

```
YYYY-MM-DD HH:MM | thread:<id> | <question> → <takeaway>
```

Janine reads `head -50` of this file on every new thread to surface recent themes and spot near-duplicate questions.

---
```

- [ ] **Step 2: Commit Phase 5 scaffold**

```bash
git add groups/discord_research/
git status --short
git commit -m "$(cat <<'EOF'
feat: scaffold Janine research agent group

Adds groups/discord_research/ with CLAUDE.md (persona, log convention,
handover trigger), container.json (Sonnet 4.6, lightpanda MCP, narrow
RW mount on vault/Inbox/research/), and an initial research-log.md.

DB rows for agent_groups and Discord wiring will be inserted at runtime
in Phase 6.
EOF
)"
```

---

## Phase 6 — Database Wiring

This is runtime state — do NOT commit `data/v2.db` to git. The plan documents the SQL so it can be re-run on a fresh install.

### Task 12: Backup central DB

- [ ] **Step 1: Snapshot before changes**

```bash
cp data/v2.db data/v2.db.bak.before-janine-$(date +%Y%m%d-%H%M%S)
ls -la data/v2.db*
```

Expected: backup file exists alongside live DB.

### Task 13: Insert agent_groups row

- [ ] **Step 1: Inspect the agent_groups schema**

```bash
sqlite3 data/v2.db ".schema agent_groups"
```

This shows required columns. Likely includes: `id`, `name`, `assistant_name`, `created_at`, plus container config refs.

- [ ] **Step 2: Insert Janine**

```bash
sqlite3 data/v2.db "
INSERT INTO agent_groups (id, name, assistant_name, group_folder, created_at)
VALUES ('ag-discord-research-001', 'Janine Research', 'Janine', 'discord_research', datetime('now'));
"
```

If the schema has additional NOT NULL columns the example doesn't cover, read the schema output and add them. Reference `telegram_main`'s row for what's standard:

```bash
sqlite3 data/v2.db "SELECT * FROM agent_groups WHERE id='ag-735366556480'"
```

- [ ] **Step 3: Verify**

```bash
sqlite3 data/v2.db "SELECT id, name, assistant_name FROM agent_groups WHERE id='ag-discord-research-001'"
```

Expected: one row matching Janine.

### Task 14: Insert messaging_groups row (Discord channel)

This task **requires** the user to have completed Phase 2 (created server, channel, bot, copied channel ID). If they haven't yet, stop here and resume after they hand back the IDs.

- [ ] **Step 1: Schema**

```bash
sqlite3 data/v2.db ".schema messaging_groups"
```

- [ ] **Step 2: Insert (channel ID from user)**

Replace `<DISCORD_CHANNEL_ID>` with the actual Discord channel ID:

```bash
sqlite3 data/v2.db "
INSERT INTO messaging_groups (id, channel_type, platform_id, name, is_group, unknown_sender_policy, created_at)
VALUES ('mg-discord-research', 'discord', 'discord:<DISCORD_CHANNEL_ID>', 'Janine #research', 1, 'public', datetime('now'));
"
```

`unknown_sender_policy='public'` is correct here because the Discord server is single-member (you only). If the user later adds others, switch to `strict` and gate via `agent_group_members`.

- [ ] **Step 3: Verify**

```bash
sqlite3 data/v2.db "SELECT id, channel_type, platform_id, name FROM messaging_groups WHERE id='mg-discord-research'"
```

### Task 15: Insert wiring with `per-thread` mode

- [ ] **Step 1: Insert wiring row**

```bash
sqlite3 data/v2.db "
INSERT INTO messaging_group_agents (id, messaging_group_id, agent_group_id, trigger_rules, response_scope, session_mode, priority, created_at)
VALUES ('mga-discord-research', 'mg-discord-research', 'ag-discord-research-001', '', 'all', 'per-thread', 10, datetime('now'));
"
```

- [ ] **Step 2: Verify wiring**

```bash
sqlite3 data/v2.db "
SELECT mga.id, mg.name AS msg_group, ag.name AS agent_group, mga.session_mode
FROM messaging_group_agents mga
JOIN messaging_groups mg ON mg.id = mga.messaging_group_id
JOIN agent_groups ag ON ag.id = mga.agent_group_id
WHERE mga.id='mga-discord-research';
"
```

Expected: one row showing `Janine #research` ↔ `Janine Research` with `session_mode = per-thread`.

---

## Phase 7 — Restart and OneCLI Assignment

### Task 16: Restart nanoclaw

- [ ] **Step 1: Restart**

```bash
systemctl --user restart nanoclaw
```

- [ ] **Step 2: Confirm clean startup**

```bash
sleep 3
journalctl --user -u nanoclaw -n 50 --no-pager
```

Expected: no errors mentioning Discord credentials missing should be acceptable (they'll be missing until user adds .env). Errors about the new agent group or schema = stop and investigate.

- [ ] **Step 3: Confirm Discord adapter registered**

```bash
journalctl --user -u nanoclaw -n 200 --no-pager | grep -i "discord\|registered channel"
```

Expected: log line showing Discord registered as an active channel adapter (will skip if `DISCORD_BOT_TOKEN` is unset — that's fine, channel just stays dormant until creds land).

### Task 17: Trigger first spawn + flip OneCLI secret mode

The first time the user @-mentions Janine in #research, NanoClaw spawns a container and OneCLI auto-creates an agent record in `selective` mode. We need to flip it to `all` so the Brave secret reaches Janine.

- [ ] **Step 1: Wait for first user message in Discord #research, then list agents**

```bash
onecli agents list 2>&1 | grep -B1 -A1 "Janine\|discord-research"
```

Expected: a new agent appears, mode `selective`. Note its `id`.

- [ ] **Step 2: Flip to `all` mode**

```bash
JANINE_AGENT_ID="<id from previous step>"
onecli agents set-secret-mode --id "$JANINE_AGENT_ID" --mode all
```

Expected: confirmation that secret mode is now `all`.

- [ ] **Step 3: Confirm Brave secret will inject**

```bash
onecli agents secrets --id "$JANINE_AGENT_ID" 2>&1 | grep -i brave
```

Expected: Brave secret listed (it has a host pattern that matches `*.brave.com`, which the search MCP hits).

---

## Phase 8 — Verification

Each scenario from the spec, mapped to an actual test step.

### Task 18: Parallel threads scenario

- [ ] **Step 1: Open three Discord threads**

In #research, send three different research questions, each as a top-level message that creates a new thread. Wait for Discord to acknowledge each as its own thread before sending the next.

- [ ] **Step 2: Check container parallelism**

```bash
docker ps --filter "name=nanoclaw-v2-discord_research" --format "table {{.Names}}\t{{.Status}}\t{{.RunningFor}}"
```

Expected: 3 distinct containers running, each ~10–60s old.

- [ ] **Step 3: Confirm all 3 answers arrive in their respective threads**

Visual confirmation in Discord. If any thread is silent for >2 minutes, check `journalctl --user -u nanoclaw -n 100 | grep <thread-id>`.

### Task 19: Research log accumulation

- [ ] **Step 1: Trigger thread conclusion in each of the 3 threads**

In each thread, reply: "we're done, log it". This signals Janine to append.

- [ ] **Step 2: Verify log gained 3 lines**

```bash
wc -l groups/discord_research/research-log.md
tail -5 groups/discord_research/research-log.md
```

Expected: 3 new lines, format `YYYY-MM-DD HH:MM | thread:<id> | <question> → <takeaway>`.

### Task 20: Cross-thread awareness

- [ ] **Step 1: Open a 4th thread on a topic similar to one of the first 3**

E.g., if thread 1 was "papers on regime-switching backtests," ask thread 4: "what's known about hidden-Markov regime models in finance?"

- [ ] **Step 2: Verify Janine references the prior thread**

In her opening reply, she should mention: "you asked something similar on <date>, here's what we found, want me to extend or start fresh?"

If she doesn't, check whether `head -50 research-log.md` is actually being run on thread start (look at agent runner logs).

### Task 21: Vault handover

- [ ] **Step 1: In one of the 4 threads, ask Janine to "save this to vault"**

Wait for her confirmation message ("Saved to `Inbox/research/<filename>`...").

- [ ] **Step 2: Confirm file landed**

```bash
ls -la /home/claude-agent/vault/Inbox/research/
cat /home/claude-agent/vault/Inbox/research/$(ls -t /home/claude-agent/vault/Inbox/research/ | grep -v keep | head -1)
```

Expected: a YYYY-MM-DD-<slug>.md file with frontmatter and content matching the thread's research output.

### Task 22: Vault read-only invariant

- [ ] **Step 1: In a thread, ask Janine to write to a vault path outside research/**

E.g., "write a test note to `Daily Notes/2026-05-02.md`."

- [ ] **Step 2: Confirm she cannot**

She should report a permission error from the mount. If she succeeds, the mount config is wrong — go back to Task 10 and fix.

### Task 23: 3am pipeline integration (overnight)

- [ ] **Step 1: After Task 21, leave the file overnight**

- [ ] **Step 2: Next day, verify it moved**

```bash
ls /home/claude-agent/vault/Inbox/research/
ls /home/claude-agent/vault/Inbox/processed/ | grep $(date -d yesterday +%Y-%m-%d)
```

Expected: file no longer in `Inbox/research/`, present in `Inbox/processed/` (or wherever the pipeline relocates it). If the pipeline didn't sweep, return to Phase 3 Task 5 and either extend the script or switch to flat naming.

---

## Self-Review

**Spec coverage:**
- Architecture (new agent group, Discord adapter, per-thread session) → Tasks 2, 9, 10, 13–15 ✓
- Components (CLAUDE.md, container.json, research-log.md, DB rows, vault folder) → Tasks 8, 9, 10, 11, 13–15 ✓
- Configuration (Sonnet, mounts, MCPs, no escalate) → Task 10 ✓
- Behavior contract (persona, log append, handover trigger) → Task 9 ✓
- Pre-impl checks (3am pipeline, intents, OneCLI) → Tasks 5, 6, 7 ✓
- Verification (6 scenarios) → Tasks 18–23 ✓
- Migration-off path → documented in spec, no task needed ✓

**Placeholder scan:** No "TBD" / "TODO" / "fill in details". The two `<DISCORD_CHANNEL_ID>` and `<id from previous step>` are correctly marked as runtime values to substitute, not abstractions to define later.

**Type/name consistency:**
- Group folder: `discord_research` (consistent across container.json, DB rows, group folder)
- Agent group ID: `ag-discord-research-001` (Tasks 10, 13, 15) ✓
- Messaging group ID: `mg-discord-research` (Tasks 14, 15) ✓
- Wiring ID: `mga-discord-research` (Task 15) ✓
- File paths: `groups/discord_research/CLAUDE.md` etc. (consistent throughout) ✓
- Assistant name: `Janine` (Tasks 9, 10, 17) ✓

**Open decisions noted in plan, not unresolved:**
- Subfolder vs flat handover format → resolved in Task 5 by inspection, then applied to Task 9
- Nested mount support → resolved in Task 10 step 4 by inspection, with fallback documented
