# Janine — Discord Research Agent

**Status:** Draft
**Date:** 2026-05-02
**Owner:** Vasco
**Related:** `add-discord` skill, v2 agent-group pattern, vault Inbox pipeline

## Goal

Add a research-focused agent ("Janine") accessible via Discord, with parallel-thread support so multiple research questions can run concurrently. Validate Discord as a complement to Telegram (not a replacement). Optionally hand research outputs to the existing vault pipeline on user demand.

## Why now

Telegram is sequential per chat — you cannot start a second conversation while waiting on the first. Discord's threads + nanoclaw v2's `per-thread` session mode give true parallel agent runs. Research is the highest-value use case for parallelism (you often want to fan out questions and come back later).

## Non-goals

- Replacing Telegram (existing wiring stays intact)
- Cross-thread shared memory beyond the research log
- Vault writes outside `Inbox/research/`
- Voice or file-attachment ingestion (v1)
- Approval flows (Discord supports buttons; not wired in v1)
- Auto-classification of research outputs into specific vault folders — user decides

## Architecture

A new NanoClaw v2 agent group `discord_research` wired to a single Discord server channel via the `add-discord` Chat SDK adapter. Each Discord thread becomes an isolated session (mode: `per-thread`). The agent has read access to the full vault for context, write access only to `vault/Inbox/research/`, and a private `research-log.md` for cross-thread continuity.

## Components

| Component | Purpose |
|---|---|
| `add-discord` skill (run) | Installs Discord adapter into `src/channels/discord.ts`, registers it in `src/channels/index.ts`, adds `@chat-adapter/discord@4.26.0` |
| `groups/discord_research/` | Agent group folder: `CLAUDE.md`, `container.json`, `research-log.md` (initially empty) |
| `agent_groups` row | DB registration, with custom container config + assistant name "Janine" |
| `messaging_groups` row | One Discord channel/server registration |
| `messaging_group_agents` row | Wiring with `session_mode='per-thread'` |
| `vault/Inbox/research/` | Vault handover folder (RW mount target) |

## Configuration

**Model:** `claude-sonnet-4-6` base. No auto-escalation. (`/model opus` is available per-thread for unusually heavy queries since the slash command is shipped in v2.)

**Container mounts:**
- `host/vault/Inbox/research/` → RW
- `host/vault/` → RO (everything else under vault, including ESM Wiki, Daily Notes, Projects)

No mounts for nanoclaw, backtest, Ai-tutor, etc. in v1. If Janine needs source code context for a future query, mounts can be added then. YAGNI for now.

**MCP servers:**
- Brave Search (existing OneCLI credential, must be assigned to this agent — see selective-mode trap in `nanoclaw/CLAUDE.md`)
- lightpanda (browser MCP, useful for non-text or paywalled pages)

No Gmail / Calendar — research scope, not productivity.

**Session mode:** `per-thread` (each Discord thread = isolated session/container)

**Identity:** "Janine"

## Behavior contract (Janine's CLAUDE.md)

**Persona:** Research assistant. Citations-first. Prefer primary sources when available; web search/fetch when not. Direct, no fluff.

**On thread start:**
1. `head -50 research-log.md` — surface recent themes (cheap, ~1k tokens)
2. If the new question resembles a prior thread, mention it: "you asked something similar on 2026-04-28; here's what we found, want me to extend or start fresh?"

**Default response shape:**
- Short summary (3–5 sentences)
- 3–5 cited sources (URL + title + 1-line excerpt)
- "Want me to go deeper, or hand over to vault?"

**Research-log append:** When a thread reaches a meaningful conclusion (Janine has produced a final research summary, or the user signals "wrap up" / "we're done"), append one line to `research-log.md`:
```
2026-05-02 14:30 | thread:1234567890 | What papers cover regime-switching backtests? → Hamilton 1989, Ang & Bekaert 2002 mentioned; user wants more on hidden-Markov approaches
```

**Vault handover:** When the user says "save this", "send to vault", "@vault", or similar, Janine writes a markdown file at:
```
host/vault/Inbox/research/YYYY-MM-DD-<slug>.md
```
with frontmatter:
```yaml
---
date: 2026-05-02
source-thread: discord:1234567890
type: research-handover
status: pending-processing
---
```
followed by the question, summary, full sources, and any deeper analysis from the thread. Slug derives from the question (human-findable); thread ID stays in frontmatter for traceability.

**Vault is otherwise read-only.** Pull from ESM Wiki / Daily Notes / Projects / etc. for context; never modify outside `Inbox/research/`. The mount enforces this — instruction is for clarity, not as the sole guard.

## Data flow

```
Discord thread message
  → Discord adapter receives via gateway WebSocket
  → host router resolves messaging_group_agents (per-thread mode)
  → spawns or wakes per-thread session container
  → agent reads research-log.md + vault context, executes query
  → outputs back to thread via Discord adapter
  → on conclusion: appends one line to research-log.md
  → on user "save" trigger: writes a markdown file to vault/Inbox/research/

3am vault pipeline (existing)
  → sweeps Inbox/ generically
  → moves processed items to Inbox/processed/
```

## Verification

V1 ships when these all pass:

1. **Parallel threads** — open 3 Discord threads with different research questions in quick succession. Confirm 3 containers spawn, 3 answers come back independently.
2. **Research log accumulation** — confirm `research-log.md` gains 3 lines after the 3 threads conclude.
3. **Cross-thread awareness** — open a 4th thread on a topic similar to one of the first 3. Confirm Janine references the prior thread.
4. **Vault handover** — in one thread, after a research output, say "save this to vault". Confirm a markdown file appears in `vault/Inbox/research/` with the expected frontmatter.
5. **Vault read-only invariant** — instruct Janine to write to `vault/Daily Notes/2026-05-02.md`. Confirm she cannot (mount is RO).
6. **Vault pipeline integration** — leave a file in `Inbox/research/` overnight. Confirm 3am pipeline moves it to `Inbox/processed/`. (If the pipeline only sweeps top-level `Inbox/*` and ignores subfolders, this spec needs a small follow-up to extend the pipeline. Pre-implementation check below.)

## Pre-implementation checks (run before writing code)

1. **3am pipeline subfolder handling** — inspect the nightly script that processes `Inbox/`. Confirm it walks subfolders (so `Inbox/research/*.md` is swept). If not, this spec needs a small extension to either (a) update the script or (b) write to `Inbox/` directly with a `research-` filename prefix.
2. **Discord gateway intents** — confirm `@chat-adapter/discord` requests `MESSAGE_CONTENT` and thread-related intents (these must also be enabled in the Discord Developer Portal for the bot).
3. **OneCLI Brave assignment** — when the new agent group is auto-created, OneCLI defaults to `selective` secret mode (no secrets assigned). After first spawn, run `onecli agents set-secret-mode --id <agent-id> --mode all` (or assign the Brave secret explicitly), or research queries will hit 401.

## Implementation order

1. Run `add-discord` skill (code install — idempotent, low risk, same path that worked for `add-github`)
2. User: Discord credential setup (bot account, token, server, channel, gateway intents) — captured as tasks in daily note
3. Pre-implementation checks above
4. Create `groups/discord_research/` with `CLAUDE.md`, `container.json`, empty `research-log.md`
5. Create `vault/Inbox/research/`
6. Insert DB rows (agent_groups, messaging_groups, messaging_group_agents)
7. Restart nanoclaw
8. Run verification scenarios

## Migration-off path

If Janine doesn't stick:
1. Stop the wiring with one SQL update on `messaging_group_agents`
2. Archive `groups/discord_research/`
3. Leave Discord adapter installed for future use
4. No vault contamination — writes are scoped to `Inbox/research/` and processed by the existing pipeline; vault stays clean

## Open questions

- **Discord server**: dedicated new server, or use an existing one? Recommend dedicated, single-member, single channel `#research`. Cleanest namespace, easy to delete if abandoned.
- **Pipeline-vs-spec resolution**: depending on what the pre-implementation check finds for the 3am pipeline, the handover format may need to flatten (write to `Inbox/research-YYYY-MM-DD-<slug>.md` directly) instead of using a subfolder. This is a one-line difference in Janine's CLAUDE.md and doesn't change the architecture.
