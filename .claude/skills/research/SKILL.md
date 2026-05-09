# `/research` Skill — Parallel Agent Research to Vault

Automate research by launching 5 parallel agents (academic, technical, applied, news, contrarian) with web search, then synthesize into atomic notes.

## What It Does

When you use `/research <topic>`, the orchestrator:
1. Detects input type: topic, question, or thesis claim
2. Routes to appropriate mode (question, thesis, or topic)
3. Launches 5 parallel agents via Agent tool
4. Each agent searches the web with a specific lens
5. Agents produce atomic note drafts
6. Orchestrator merges, deduplicates, adds wikilinks, tags with `#pesquisa`
7. Commits to vault and reports findings

## Invocation

```
/research "momentum premium persistence across asset classes"       # Topic mode
/research "Is machine learning adoption accelerating in banking?"  # Question mode
/research --thesis "AI augmentation changes governance bottlenecks" # Thesis mode
/research "topic" --deep                                            # 8 agents (includes systematic, skeptic, practitioner)
/research "topic" --no-commit                                       # Dry-run: output notes, no vault commit
/research "topic" --min-time 5                                      # Defer to Week 2 (llm-wiki feature)
```

## Modes

### Topic Mode (Default)

**Input:** A general topic  
**Agents:** 5 parallel searches with distinct lenses

| Agent | Lens | Search Focus |
|-------|------|--------------|
| Academic | Theory & research | Peer-reviewed, frameworks, first-principles |
| Technical | Implementation | Tools, systems, infrastructure, code patterns |
| Applied | Use cases | Real-world applications, case studies, adoption |
| News | Current events | Recent developments, announcements, trends |
| Contrarian | Alternative views | Criticism, limitations, risks, counterarguments |

**Each agent:**
- Performs 2–3 targeted web searches matching their lens
- Reads 2–3 sources (WebFetch)
- Produces 2–3 one-paragraph atomic insights
- Includes 1-2 wikilinks to existing vault notes (grep for keyword matches)

**Orchestrator then:**
- Merges outputs: 5 agents × 3 insights = ~15 raw insights
- Deduplicates: if >70% overlap, merge into one
- Result: 3–5 canonical atomic notes
- Adds tags: `#pesquisa #profissional` (or `#pessoal` if personal topic)

### Question Mode

**Input:** A specific question  
**Process:**
1. Parse question: extract sub-questions (e.g., "What is X, how does it work, why does it matter?")
2. Assign each sub-question to an agent
3. Agents search for direct answers
4. Agents produce concise answer notes
5. Orchestrator synthesizes into a playbook: 1 overview note + 2–3 detail notes

**Output:** Playbook-style atomic notes with clear Q&A structure

### Thesis Mode (--thesis flag)

**Input:** A claim or hypothesis  
**Process:**
1. Parse thesis: identify key terms and assumptions
2. Launch 4 agents in parallel:
   - **Pro agent:** evidence supporting the thesis
   - **Con agent:** evidence contradicting it
   - **Mechanistic agent:** how/why the mechanism works
   - **Meta agent:** second-order effects, hidden assumptions, boundary conditions
3. Each agent produces 2–3 notes with evidence
4. Orchestrator synthesizes into:
   - 1 summary note with verdict: **Supported / Partially supported / Contradicted / Mixed**
   - 3–4 evidence notes (one per agent output)

**Output:** Thesis evaluation notes, tagged `#pesquisa` + context tag (e.g., `#governance`, `#finance`)

## Implementation

### Phase 0: Parse Input & Route

```
if input.contains("?"):
  → Question Mode
elif flag == "--thesis":
  → Thesis Mode
else:
  → Topic Mode
```

### Phase 1: Launch Agents

Create 5 Agent tool calls in parallel (or 8 with `--deep`).

**Agent prompt template:**
```
You are searching the web for [LENS] insights on: [TOPIC]

Your job:
1. Perform 2-3 targeted web searches with keywords matching your lens
2. WebFetch each result and extract 1–2 key insights
3. For each insight, identify if it links to existing vault concepts:
   - Check vault for keywords: grep /home/claude-agent/vault/Zettelkasten/
   - List 1-2 matching note names as [[wikilinks]]
4. Produce output:
   - Insight 1: [one paragraph] → [[vault-note]]
   - Insight 2: [one paragraph] → [[vault-note]]
   - Insight 3: (optional) [one paragraph] → [[vault-note]]

Format: Markdown, no fancy structure. Just paragraphs + wikilinks.
Include sources at bottom: "Sources: [URL], [URL]"
```

**Parallel dispatch:**
- Academic agent: search for "research", "study", "framework", "theory"
- Technical agent: search for "implementation", "system", "tool", "architecture"
- Applied agent: search for "case study", "adoption", "use case", "real-world"
- News agent: search for news from past 3 months (add "2026" to date)
- Contrarian agent: search for "risks", "limitations", "criticism", "fails"

### Phase 2: Merge & Deduplicate

Read all 5 agent outputs. For each pair of insights:
- If content overlap > 70%: merge into single note (cite both sources)
- Otherwise: keep both

### Phase 3: Create Atomic Notes

For each merged insight:
1. **Filename:** kebab-case, specific title (not generic)
   - Good: `momentum-premium-persistence-equities-bonds`
   - Bad: `research-momentum`
2. **Frontmatter:**
   ```yaml
   ---
   date: YYYY-MM-DD
   type: Research
   source: /research "[original-topic]"
   agents: academic, technical, applied, news, contrarian
   ---
   ```
3. **Content:**
   ```markdown
   # [Insight as statement, not question]
   #pesquisa #profissional
   
   [One paragraph explaining clearly.]
   [Add [[wikilinks]] inline.]
   
   ## Sources
   - [URL1] ([Agent])
   - [URL2] ([Agent])
   ```
4. **Constraints:**
   - 1–2 paragraphs max
   - 1–2 wikilinks per note
   - Self-contained (don't assume prior context)

### Phase 4: Commit & Report

```bash
cd /home/claude-agent/vault
git add Zettelkasten/
git commit -m "research: [topic] via 5-agent synthesis"
git push
```

**Report to Telegram:**
```
_Research: [topic]_

Generated 3 atomic notes via 5-agent synthesis:
- [[note-1]] — [one-line desc] (academic, technical)
- [[note-2]] — [one-line desc] (applied, news)
- [[note-3]] — [one-line desc] (contrarian)

_Next steps:_ [suggestion from pro/con synthesis, if applicable]
```

## Flags

| Flag | Effect | Example |
|------|--------|---------|
| `--deep` | 8 agents (add systematic, skeptic, practitioner) | `/research "AI governance" --deep` |
| `--thesis` | Thesis mode: 4 agents (pro/con/mechanistic/meta) → verdict | `/research --thesis "AI changes governance"` |
| `--no-commit` | Dry-run: output notes as markdown, no vault write | `/research "topic" --no-commit` |
| `--min-time N` | Defer: schedule task to run in N minutes (Week 2 feature) | (deferred) |

## Error Handling

- **Agent timeout:** If an agent exceeds 30s, use its partial output
- **No search results:** Agent reports "No results found" and skips
- **Vault write failure:** Report error, output notes as markdown for manual save
- **Git push failure:** Report error, notes on disk but uncommitted

## Testing

```
/research "momentum premium persistence across asset classes"
```

Verify:
- ✅ 3–5 atomic notes created
- ✅ Each has frontmatter with date, source, agents list
- ✅ `#pesquisa` tag present
- ✅ 1–2 wikilinks per note (grep vault for matches)
- ✅ Telegram report sent with note list

## Comparison to NotebookLM Approach

| Aspect | NotebookLM | 5-Agent |
|--------|------------|---------|
| Dependencies | `notebooklm-py`, credentials | None (use built-in tools) |
| Search time | ~30s per notebook | ~10s per agent (parallel) |
| Output flexibility | Fixed (quiz/mindmap) | Custom (atomic notes) |
| Vault integration | Manual transform | Automatic |
| Source quality | Depends on notebook | Diverse (5 lenses) |
| Cost | Free tier deprecated | Anthropic API (existing) |

**Removed:** Dependency on NotebookLM, local Python wrapper, notebook preservation logic  
**Added:** Parallel agent pattern, flexible routing (topic/question/thesis), automatic wikilink detection

