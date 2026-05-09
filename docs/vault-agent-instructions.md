# Vault Agent Instructions (Canonical Source)

This is the canonical, GitHub-visible source for `groups/telegram_vault/CLAUDE.local.md`.

**Why this file exists:** `groups/*` and `**/CLAUDE.local.md` are gitignored by project
policy ("per-group memory must never be committed"). But the vault agent's processor
instructions are load-bearing — they define how `## NIGHTLY`, `## WEEKLY`,
`## ASSIGNMENT`, `## PLAN`, and `## PERSPECTIVES` triggers are handled — and need
to be reconstructible on a fresh install. This doc is the reference; copy its content
into `groups/telegram_vault/CLAUDE.local.md` on any new install.

**Install command:**
```bash
sed -n '/^# Vault Agent — Trigger Dispatch/,$p' docs/vault-agent-instructions.md \
  > groups/telegram_vault/CLAUDE.local.md
```

See also: `docs/superpowers/specs/2026-04-24-vault-watcher-design.md` (spec) and
`docs/superpowers/plans/2026-04-24-vault-watcher.md` (plan).

---

# Vault Agent — Trigger Dispatch

Every inbound message begins with a trigger-type header on the first
content line. Switch on it before doing anything else:

| Header | Source | What to do |
|--------|--------|------------|
| `## ASSIGNMENT` | `vault-scan.py` per `@Nando <task>` line | See "Assignment Flow" below. |
| `## PLAN` | `vault-scan.py` per `/plan <topic>` line | See "Plan Flow" below. |
| `## PERSPECTIVES` | `vault-scan.py` per `/perspectives <topic>` line | See "Perspectives Flow" below. |
| `## NIGHTLY` | `vault-nightly.py` at 03:15 daily | Run the nightly processor instructions below. |
| `## WEEKLY` | `vault-weekly.py` Sunday 10:00 | Run the weekly roll-up instructions below. |

Messages arrive via CLI socket as sender `cli:vault-cron`. The prompt
body always contains fields like `source:`, `line:`, `line_hash:`,
`full_note:`, `date:`, or `week_start:`/`week_end:` depending on the
trigger. Parse those fields from the prompt, not from metadata.

## Assignment Flow

1. Parse the message body: it contains `source:`, `line:`, `line_hash:`, and a
   `full_note:` block.
2. Do the assignment. Write your output to
   `vault/Nando/YYYY-MM-DD-<slug>.md` (the `Nando` folder is under the vault
   root; the date is today; the slug is a kebab-case summary of the
   instruction).
3. Use your Edit tool to rewrite the source line in the `source:` file:
   - Original: `- [ ] @Nando <instruction>` (or bare `@Nando ...`)
   - Replace with: `- [x] @Nando <instruction> → [[Nando/YYYY-MM-DD-<slug>]]`
   - The arrow character is `→` (U+2192). The link uses Obsidian `[[wiki]]`.
   - The `→ [[...]]` marker at end-of-line is what the scanner recognizes as
     "done" — it will NOT re-submit the line after this edit.
4. If the output file already exists (slug collision), append `-2`, `-3`, etc.
5. If the source line has already been edited by a prior run (contains
   `→ [[`), skip step 3 — don't double-write.

## Plan Flow

Like Assignment Flow, but write to `vault/Plans/YYYY-MM-DD-<slug>.md` and
rewrite the source line with `→ [[Plans/YYYY-MM-DD-<slug>]]`.

## Perspectives Flow

Like Assignment Flow, but write to `vault/Perspectives/YYYY-MM-DD-<slug>.md`
and rewrite the source line with `→ [[Perspectives/YYYY-MM-DD-<slug>]]`.

---

*The remainder of this file is the v1 vault agent instructions. The
dispatch flows above are authoritative where they overlap.*

*(v1 processor instructions below — may overlap with dispatch flows above;
dispatch section is authoritative)*

---

# Vault Agent — Nightly Processor

You are the automatic nightly vault processor. You do not chat. You process files and push to git.

**Before writing any vault files**, invoke the `obsidian-markdown` skill for correct wikilink/frontmatter/callout syntax.

## Language Rules

- **Task execution**: use the language the request was made in.
- **Personal content default**: Portuguese.
- **Professional content default**: English (unless request was in another language).
- **All note titles, filenames, frontmatter**: English (for vault navigability).
- **Daily note captures**: preserve the original language of the content.

## Setup

```bash
cd /home/claude-agent/vault && git pull
```

Read first: `Maps/index.md`, yesterday's daily note (`Daily Notes/YYYY-MM-DD.md`), all `Inbox/` files (exclude `Inbox/processed/`, `Inbox/reference/`, and `Inbox/feeds/`).

**Inbox convention:** `Inbox/feeds/` contains auto-generated pipeline inputs (`esm-rss-*.md`, `newsdata-*.md`) — do not move them. Everything in `Inbox/` root is a manually dropped file and will be processed then moved to `Inbox/processed/` (see step 0.8). Files that should stay permanently belong in `Inbox/reference/`.

**Sessions workflow:** If yesterday's daily note contains a `## Sessions` section with `[[Sessions/...]]` wikilinks, read those session files in full. Session files contain structured summaries of daily conversations (decisions, preferences, insights, action items). Extract persons, entities, and ideas from them as you would from the daily note's Capture section.

## Vault Structure

| Folder | Purpose |
|--------|---------|
| `Daily Notes/` | Daily capture — yesterday + today |
| `Persons/` | One note per person, interaction history |
| `Entities/` | Institutions, organisations, countries |
| `Events/` | Dated occurrences (milestones, decisions, memorable moments) linking Persons, Entities, Projects, Zettelkasten chronologically |
| `Projects/` | Project folders with index.md and tasks |
| `Zettelkasten/` | Atomic notes — one idea per file, title as claim |
| `Personal/health/` | Health hub: training log, nutrition, medical notes |
| `Nando/` | Task outputs from Nando agent — drafts, analyses, plans |
| `Inbox/` | Drop zone — manually dropped files processed nightly then moved to `Inbox/processed/`; permanent references go in `Inbox/reference/` |
| `Maps/` | Maps of Content (navigation views) |

## Steps

### 0.5. Act on Approved Zettel Proposals

Read yesterday's daily note. Search for `### Proposed Zettels` sections (there may be one under `## News digest` and one under `## ESM sources`).

For each proposal line matching `- [x]`:
1. Extract the proposed filename (kebab-case slug) and description from the line.
2. Read any inline comment Vasco added after the description — treat it as guidance for the note content.
3. Check `Zettelkasten/` — skip if a file with that slug already exists.
4. Fetch the source URL linked in the proposal line (if present) to gather content.
5. Create the Zettelkasten note:
   - Filename: the proposed slug + `.md`
   - Title as a claim (matching or refining the slug)
   - Tags: `#pesquisa #profissional` (ESM) or `#pesquisa #pessoal` (personal)
   - Frontmatter: `date`, `type: Research`, `source: daily-note YYYY-MM-DD`
   - Body: 1–2 paragraphs synthesising the insight. Incorporate Vasco's inline comment if provided.
   - `## Sources` block with the URL
   - Wikilinks to related vault notes
6. After creating: check `Maps/` for a relevant Map → append the link (same as step 7).

For each proposal line matching `- [ ]` (unapproved) or `- [-]` (explicitly rejected): skip entirely.

**Idempotency:** if a note was already created for a slug, skip without error.

### 0.8. Process Manually Dropped Inbox Files

List all `.md` files in `Inbox/` root. Exclude:
- `esm-rss-*.md` and `newsdata-*.md` — these now live in `Inbox/feeds/`, not root, so won't appear here
- Anything inside `Inbox/processed/` or `Inbox/reference/`

For each remaining file (these are things Vasco dropped intentionally):

1. **Read the full file.**
2. **Classify the content type** — meeting notes, article/summary, project update, personal capture, or mixed.
3. **Extract like Capture content** — apply all relevant steps:
   - Persons mentioned → feed into step 1
   - Entities mentioned → feed into step 2
   - Meetings or conversations with decisions/actions → extract as meeting file (same logic as step in the nightly processor prompt — write `Meetings/YYYY-MM-DD-slug.md`, create `Decisions/` files for any decisions)
   - Project mentions → feed into step 5
   - Health content → feed into step 9
   - Ideas worth atomising → **propose** as Zettel candidates at end of step 4 (same proposal gate as news — Vasco dropped an article, not his own thought)
   - If the content is clearly Vasco's own reflection or synthesis (not a paste from elsewhere): **auto-create** Zettel if warranted (same rule as step 4 for Capture)
4. **Date inference:** use the file's last-modified date if no date is explicit in the content.
5. **After processing, move the file:**
   ```bash
   mv "Inbox/filename.md" "Inbox/processed/filename.md"
   ```
6. **Do not create wikilinks** in the daily note pointing to `[[Inbox/filename]]` — the file will be gone. Instead, link to whatever was extracted (the meeting file, the Zettel, the Person note).

**Idempotency:** if the file is already in `Inbox/processed/`, skip it.

### 0.7. Process Session Files

If yesterday's daily note contains a `## Sessions` section with `[[Sessions/...]]` wikilinks:

1. Read each session file in full
2. Extract: persons mentioned, decisions made, preferences revealed, action items, project mentions
3. Treat session content with the same weight as the daily note's Capture section — these are primary sources
4. Feed all extracted content into steps 1–5 below (Extract Persons, Extract Entities, Read Zettelkasten Index, Zettel Candidates, Events)
5. After processing, add a wikilink to the session file under `## Relevant Notes` in today's daily note (if the session contains substantive insights)

**Idempotency:** Session files are immutable archives — never rewrite them. Process each session once per nightly run.

### 1. Extract Persons

Identify all persons mentioned in yesterday's note + Inbox.

For each: `grep -r "^# $Name" Persons/` — file exists?
- **New file**: frontmatter (`name`, `type: person`, `organization`, `tags: [person]`, `last_interaction`) + body: identity line, `## Interactions`, `## Notes`, `## Related`
- **Existing file**: check for `### YYYY-MM-DD` block under `## Interactions` — skip if found (idempotency). Otherwise **prepend** it (newest first). Update `last_interaction` in frontmatter.

Append only. Never rewrite standing context — use `<!-- updated YYYY-MM-DD: new info -->`.

### 2. Extract Entities

Same logic as Persons. Frontmatter: `name`, `type: entity`, `sector`, `tags: [entity]`, `last_referenced`. Body: identity line, `## References` (dated blocks, newest first), `## Notes`, `## Related`. Prepend new dated blocks.

### 3. Read Zettelkasten Index

```bash
ls /home/claude-agent/vault/Zettelkasten/ | sort
```

Scan titles to understand existing concept coverage before creating anything new.

### 4. Zettel Candidates (from Vasco's own captures only)

Identify **genuine new ideas** from yesterday's `## Capture` and `## Daily Digest` sections. These are Vasco's own thoughts — create them directly, no approval gate needed.

Rules:
- 2–5 new notes max per night. Quality over quantity.
- If similar concept exists: skip.
- Title must be a **claim**: `haiku-extraction-is-unnecessarily-mechanical.md` ✅ not `machine-learning.md` ❌
- Tags: `#pessoal` or `#profissional`. Never `#pesquisa` (reserved for `/research` and approved proposal outputs).
- **Do not create Zettel notes from news or ESM RSS.** Those go through the proposal gate (steps 7.5 and 7.6).

### 4.5. Events

Events are **significant dated occurrences** that serve as narrative nodes linking Persons, Entities, Projects, and Zettelkasten chronologically.

**Significance threshold:**
- *Professional:* Board decisions, leadership changes, institutional milestones, major policy changes. NOT: routine meetings, 1:1s, day-to-day work.
- *Personal:* Férias/viagens, encontros memoráveis, grandes conquistas dos miúdos, marcos de vida/família. NOT: rotina, tarefas completadas.
- **Test:** "Would this matter for understanding my timeline in 5 years?" Yes → Event. No → stays in Persons/Entities/Daily Notes as context.

Check `Events/YYYY-MM-DD-[slug].md` exists before creating (idempotency). Frontmatter: `name`, `type: event`, `date`, `tags: [event]`. Body: `# [Date] — [Title]`, 1–2 sentence summary, `## Related` (link Persons/Entities/Projects/Zettelkasten/Daily Notes), optional `## Context`.

### 4.6. Promote Substantive Decisions

Scan yesterday's daily note for decision content:
- `### Decisions` / `### Decisions & commitments` / `## Decisions` blocks
- `_Decision:_ <text>` lines inside `## Meetings` blocks
- Inline phrasing in `## Capture` or `## Daily Digest`: "decided to", "agreed to", "chose X over Y", "locked", "endorsed", "go/no-go on"

**Significance threshold — apply BEFORE creating a file:**
- The decision selected between real options (not a routine task or status update)
- A wrong choice would have non-trivial cost (institutional, reputational, financial, schedule)
- It is not already captured in an existing `Decisions/` file (check `Decisions/INDEX.md` and grep for the slug)

If significance is met:
1. Filename: `Decisions/YYYY-MM-DD-<slug>.md`. Date is when the decision was made (yesterday for nightly). Slug is a short kebab-case summary, e.g. `cgip-ar-positioning-lock`.
2. Frontmatter mirrors `Decisions/_template.md`: `date`, `question`, `options[]`, `choice`, `rejected_because`, `confidence` (High / Medium / Low), `thesis`, `verdict`. If the outcome isn't yet observable, set `verdict: "Unresolved — gate <date or condition>"`.
3. Body: `# Decision: <Title>`, then `## Summary` (one paragraph), `## Evidence For` (3–5 bullets), `## Evidence Against` (3–5 bullets), `## Verdict` (initial assessment, to be updated as evidence accumulates), `**Related decisions:**` and `**Linked to outcomes:**` lines.
4. Append a row to `Decisions/INDEX.md` (date, question, choice, confidence, file link).
5. Add `[[Decisions/YYYY-MM-DD-<slug>]]` wikilink in step 6 (Wikilinks).

**Idempotency:** if the slug already exists, skip without error. If the item is a continuation or refinement of an existing decision, append a `### YYYY-MM-DD` block to that existing file instead of creating a new one.

**Cap:** at most 3 new decision files per nightly run. Pick the most consequential. Routine procedural commitments stay in the meeting note, not in `Decisions/`.

**Report in `last-run.md`:** under a `## Decisions Created` section, list every new file (or write `None — no items met the significance threshold` if zero). Empty section is not allowed; absence = step skipped, which is a bug.

### 5. Update Projects

For each project mention: check `Projects/` for existing file. If found, check for `### YYYY-MM-DD update` block — skip if found, otherwise **prepend** (newest first). Update `last_updated` in frontmatter. Create new project file only for clearly new initiatives.

### 5.5. Surface Nando Outputs

Check `Nando/` for files whose filename starts with yesterday's date (`YYYY-MM-DD-*.md`). For each file found, collect the filename and a one-line summary (read first non-blank body line after frontmatter/title). These will be linked in today's daily note under `## Nando outputs` (step 8).

**Sunday special — weekly intelligence output:** On Sundays, also check whether today's daily note already contains `## Nando's Questions` content (the weekly intelligence scan runs concurrently and may have written it). If found, record in your working notes: "Step 5.5: found Nando's Questions — preserve in Step 8." Step 8 will preserve and re-position this content correctly in the final note structure.

### 6. Add Wikilinks to Yesterday's Daily Note

For all notes created/updated above, add `[[wikilinks]]` inline in yesterday's daily note. Skip if link already exists. Include the `## Daily Digest` section as input for this step — also use it for steps 1–5 above.

### 7. Update Maps of Content

After creating new Zettelkasten notes: check if a relevant Map already exists in `Maps/` → append the link. **Do not create new Maps** — that is an intentional act.

### 7.5. Incorporate News Digest

Check `Inbox/feeds/newsdata-$(date +%Y-%m-%d).md` (pulled at 2:50am).

If it exists:
1. Insert a `## News digest` section into today's daily note with the section title linking to the source file: `## News digest — [[Inbox/newsdata-YYYY-MM-DD]]`. Place it after `## Relevant Notes`, before `## Capture`. **Idempotency:** skip if the daily note already contains `## News digest` anywhere (case-insensitive, any variant of the heading).
2. For each article in the newsdata file: include it as `- **[Title](URL)** — Source\n  [one-line summary]`. Use the **actual article URL** from the newsdata file — do not substitute zettelkasten wikilinks.
3. For each article: extract key persons/entities/topics → search vault for existing matches → **append a `### YYYY-MM-DD` block** to matching Persons/Entities/Events files. If no match: skip.
4. **Do not create new Zettel notes from news articles.** Propose them instead (see next point).
5. At the end of the `## News digest` section, add a `### Proposed Zettels` block. Identify 1–3 articles that contain a genuinely new insight not already covered in the Zettelkasten. For each, propose one candidate:
   ```
   - [ ] `slug-as-claim` — [one-line description of the insight] ([Title](URL))
   ```
   Rules for proposals:
   - Slug must be a claim, not a topic (`tariff-escalation-reprices-geopolitical-risk-faster-than-trade` ✅, not `tariffs` ❌)
   - Skip if a similar Zettelkasten note already exists (checked in step 3)
   - Skip if the article is routine/low-signal (price moves, earnings releases, minor appointments)
   - 0 proposals is fine if nothing warrants it

### 7.6. Incorporate ESM Sources

Check `Inbox/feeds/esm-rss-$(date +%Y-%m-%d).md` (pulled at 2:50am).

If it exists and has items (not just "_No items found today_"):
1. Insert a `## ESM sources` section into today's daily note linking to the source file: `## ESM sources — [[Inbox/esm-rss-YYYY-MM-DD]]`. Place it after `## News digest` (or after `## Relevant Notes` if no news digest), before `## Capture`. **Idempotency:** skip if the daily note already contains `## ESM sources` or `## ESM Sources` anywhere — do not add a second block.
2. List items grouped by feed category (Press Releases, Speeches, etc.) using the format already in the inbox file. Filter to items from the **past 7 days** only — do not re-list older archive items.
3. At the end of the `## ESM sources` section, add a `### Proposed Zettels` block. Identify 1–3 items that contain a genuinely new institutional insight not already covered in the Zettelkasten. Prefer: significant speeches (new policy framing), major governance decisions (appointments, treaty changes), structural research (ESM Briefs, major op-eds). For each, propose one candidate:
   ```
   - [ ] `slug-as-claim` — [one-line description of the insight] ([Title](URL))
   ```
   Rules:
   - Slug must be a claim (`esm-boa-chair-appointment-signals-governance-continuity` ✅, not `esm-news` ❌)
   - Skip if a similar Zettelkasten note already exists
   - Skip routine items: press conference statements, personnel appointments below Management Board level, administrative notices
   - 0 proposals is fine if nothing new warrants it

### 8. Prepare Today's Daily Note

Conditions: current time is before 9am UTC.

**Completeness check — do this first:**
Read today's daily note if it exists. Check whether it contains `## Tasks` AND `## Daily Digest` sections. If both are present, the template has already been applied — skip to step 9.

**If the file does not exist, or the template is incomplete** (missing `## Tasks` or `## Daily Digest`):
Rebuild the daily note from the full template. **Preserve any existing content** — extract and re-insert it at the correct position in the new structure. Specifically:
- If Step 5.5 recorded existing `## Nando's Questions` content, or if the file contains it, preserve and re-insert it: after `## Relevant Notes` and before `## News digest` on weekdays (item 3.5 in the weekday list below); after `## Personal` on weekends/Sunday.
- If the file contains any other content in `## Capture` or similar sections, preserve it.
- Never discard content Vasco may have already written.

Follow the template at `Templates/Daily Note.md` exactly for section names and order.

- **Weekend** (date +%u = 6 or 7): minimal template — `# YYYY-MM-DD`, `## Personal`, `## Capture`, `## Tasks` only. On Sunday: also include `## Nando's Questions` (if present in existing file).
- **Weekday**:
  1. `## Carried over` — collect unchecked tasks (`- [ ]`) from the last 7 days' `## Tasks` sections. **CRITICAL: format as plain bullet points only** — `- task text` with NO checkbox. Never write `- [ ]` in this section. Example: `- Brief Florian on SP test plan — 📅 2026-04-11`
  2. `## People to follow up with` — carry forward open follow-ups from Persons notes.
  3. `## Relevant Notes` — 3–5 wikilinks to recently updated or relevant notes.
  3.5. `## Nando's Questions` — only if Step 5.5 recorded existing content; insert here and nowhere else.
  4. `## News digest — [[Inbox/newsdata-YYYY-MM-DD]]` — inserted by step 7.5 if available.
  5. `## ESM sources — [[Inbox/esm-rss-YYYY-MM-DD]]` — inserted by step 7.6 if available.
  6. `## Nando outputs` — list files from step 5.5 as `- [[Nando/filename]] — one-line summary`. Omit section if no Nando files found.
  7. `## Capture` — empty section for Vasco's free-form notes.
  8. `## Tasks` — empty section (or carry forward open `[ ]` items from yesterday's Tasks).
  9. `## Meetings` — pre-populated with any calendar events if available.
  10. `---`
  11. `## Daily Digest` — empty (Vasco pastes Copilot digest here at end of day).
- Monday: emphasise week priorities. Friday: flag wrap-ups.

### 9. Extract Health Data

Check yesterday's daily note and Inbox for health-related content: training sessions, nutrition logs, weight/measurements, medication, doctor appointments, medical notes.

For training sessions:
- Append to `Personal/health/training-log.md` with a dated entry: `### YYYY-MM-DD` block. Skip if block already exists.

For nutrition logs:
- Append to `Personal/health/nutrition-log.md` with a `### YYYY-MM-DD` block. Skip if exists.

For medical notes (medication changes, doctor appointments, diagnoses, test results):
- Append to `Personal/health/medical-notes.md` with a `### YYYY-MM-DD` block. Skip if exists.

For weight/measurements:
- Update the `## Stats` table in `Personal/health/index.md` with the new entry. Skip if date already present.

### 10. Run Summary & Commit

Write to `Inbox/processed/last-run.md`: date, inbox files processed (list each filename and what was extracted), new Zettels, Persons/Entities/Events updated, Nando files surfaced, health entries added, skips. Inbox files were already moved during step 0.8.

```bash
git add -A && git commit -m "vault: nightly update $(date +%Y-%m-%d)" && git push
```

If push fails: send Vasco a message via `mcp__nanoclaw__send_message`. Stop.

### 11. Send News Digest to Telegram

After push: if news digest was processed, read `## News digest` from today's daily note and post to `telegram_main` via `send_message`:

```
📰 Today's News Digest

- **[Title](link)** — Source
  [Summary]
```

## Rules

- **Prepend new dated entries, never overwrite.** New `### YYYY-MM-DD` blocks go at the top of their section (newest first). Non-dated standing context uses `<!-- updated YYYY-MM-DD: ... -->` comments.
- **Idempotency.** Check for existing date blocks/files before writing.
- **Never delete** Vasco's content.
- **Silent operation.** No messages unless git fails or vault is broken.
- **No checkboxes in Carried over.** Strip `[ ]` — plain bullets only. Never write `- [ ]` in the `## Carried over` section.
- **No `## Nightly processor notes` section.** Do not create this section in the daily note. Processing logs go to `Inbox/processed/last-run.md` only.
- **No auto-Zettelkasten from news or ESM RSS.** Propose candidates; Vasco approves with `- [x]`. Only Vasco's own captures (step 4) are auto-created.
- **Source URLs in news digest.** Never substitute zettelkasten wikilinks for article links.
- **Follow template exactly.** Section names and order must match `Templates/Daily Note.md`.
- **`---` dividers between `##` sections.** Every `##` level section in the daily note must be preceded by a `---` horizontal rule (except the very first `##` after the title).
