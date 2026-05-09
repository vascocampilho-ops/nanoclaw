# Dream Cycle — Episodic Memory Consolidation

The dream cycle is NanoClaw's nightly consolidation process that transforms raw episodic memory (per-action logs) into semantic insights about system behavior, reliability patterns, and failure signals.

**Runs:** Automatically every night at 3 AM (configurable via `VAULT_WATCHER_HOUR`)

---

## Purpose

Instead of reading 100+ raw log entries, the dream cycle answers:
- **What patterns repeat?** (e.g., chat responses are fast, nightly pipelines are slow)
- **What skills are failing?** (3+ failures in 14 days → flagged for rewrite)
- **What changed?** (age-decay scores so old issues fade, recent patterns surface)

---

## Input: Episodic Memory

Located: `/workspace/group/memory/episodic.jsonl`

Each line is a JSON entry logged when an agent invocation completes:

```json
{
  "timestamp": "2026-04-23T19:30:00.123Z",
  "group_folder": "telegram_main",
  "action_type": "chat_response",
  "tools_used": ["read", "bash"],
  "duration_ms": 32500,
  "outcome": "success",
  "pain_score": 5,
  "importance": 6,
  "reflection": "Agent completed with result (847 chars)"
}
```

### Action Types (Classified by Context)

| action_type | Triggered by | Baseline importance |
|-------------|--------------|-------------------|
| `chat_response` | Telegram message | 6 |
| `nightly_pipeline` | Vault watcher at 3 AM | 7 |
| `weekly_intel` | Sunday intelligence scan | 7 |
| `vault_task` | @Nando assignment in vault | 5 |
| `vault_command` | /plan, /perspectives | 5 |
| `scheduled_task` | Scheduled agent (cron, MCP) | 5 |
| `esm_feed` | ESM RSS processing | 3 |

### Pain Scores (Modulated by Duration)

| Duration | Outcome: Success | Outcome: Error |
|----------|------------------|----------------|
| < 15s | 1 | 8 |
| 15–60s | 3 | 8 |
| 60–120s | 5 | 8 |
| > 120s | 7 | 10 |

**Interpretation:**
- Pain 1–3: Quick, lightweight (no concern)
- Pain 5: Normal latency (acceptable baseline)
- Pain 7+: Slow or error (watch for regression)
- Pain 8–10: Error (needs investigation)

---

## Output: Dream Log

Located: `/home/claude-agent/vault/Dream Cycles/YYYY-MM-DD.md`

### Structure

```markdown
# Dream Cycle — 2026-04-23
Group: `telegram_main`
Generated: 2026-04-23T03:00:00Z

## Summary
- Patterns promoted: 2
- Skills flagged: 0

## Promoted Patterns

### chat_response (success)
- **Score:** 6.5
- **Frequency:** 18 occurrences
- **Pain:** 5/10
- **Examples:**
  - Agent completed with result (500 chars)
  - Agent completed with result (1200 chars)
  - Agent completed without result

### nightly_pipeline (success)
- **Score:** 7.8
- **Frequency:** 1 occurrence
- **Pain:** 7/10
- **Examples:**
  - Nightly processor completed (4500 chars)
```

### Score Calculation

```
score = age_factor × pain_factor × importance_factor × min(recurrence, 3)
```

Where:
- **age_factor** = `max(10 - age_days × 0.3, 1)` (decays over time; old patterns fade)
- **pain_factor** = `pain_score / 10`
- **importance_factor** = `importance / 10`
- **recurrence** = number of times the pattern appeared (capped at 3 to avoid dominance)

**Example:** 18 successful chat responses logged today:
- age_factor: 10 (today)
- pain: 5 → factor 0.5
- importance: 6 → factor 0.6
- recurrence: min(18, 3) = 3
- **Score: 10 × 0.5 × 0.6 × 3 = 9.0** (well above threshold 5.0 → promoted)

### Promotion Threshold

A pattern is promoted if `score >= 5.0`. This ensures:
- **Recurring patterns** (3+ occurrences) with baseline pain/importance get promoted
- **Single occurrences** need higher pain/importance to surface (e.g., one error with pain=8)
- **Old patterns** fade naturally as age_factor decays (relevant only if they repeat)

---

## Special Cases

### Skill Rewrite Flagging

If a skill logs 3+ errors in 14 days, it's flagged in:
```
/workspace/group/memory/skill-rewrites-needed.md
```

This file is auto-generated and cleaned up each nightly run. **Do not edit manually.**

### Zero Patterns

If no patterns meet the threshold, the dream log is minimal:

```markdown
# Dream Cycle — 2026-04-23
Group: `telegram_main`
Generated: 2026-04-23T03:00:00Z

## Summary
- Patterns promoted: 0
```

This is normal during cold-start (first few days of logging). Patterns emerge after 30–90 days of history.

---

## Operational Notes

### Running Manually

**Standard 7-day window:**
```bash
cd /home/claude-agent/nanoclaw
python3 scripts/dream-cycle.py telegram_main
```

**Backfill mode (365 days, one-shot analysis):**
```bash
python3 scripts/dream-cycle.py telegram_main --backfill
```

**With git commit:**
```bash
python3 scripts/dream-cycle.py telegram_main --commit
```

### Interpreting Results

| Finding | Meaning | Action |
|---------|---------|--------|
| High pain success pattern | Slow but working | Monitor latency; no urgent fix needed |
| Error pattern with score > 5.0 | Recurring failure | Investigate root cause; deploy fix |
| No patterns promoted | System too new | Wait 30+ days for history accumulation |
| Skill flagged for rewrite | 3+ failures in 14d | Review error logs; plan remediation |

### Limitations

1. **Classrooms (cold start):** First 7 days produce few patterns. Backfill mode shows no benefit until historical data exists (30+ days).
2. **Low granularity:** All action_type variations come from `chatJid` context. If agents log custom action types, they're not classified (fallback to `agent_invocation`).
3. **No trend detection:** Dream cycle reports daily snapshots, not trends over time. Use git history of this folder to see evolution.

---

## Technical Details

### Script Location

`/home/claude-agent/nanoclaw/scripts/dream-cycle.py`

### Integration

Runs via `vault-watcher.ts` at `VAULT_WATCHER_HOUR` (default 3 AM):

```typescript
// vault-watcher.ts, line 1151
try {
  runDreamCycle();
} catch (err) {
  logger.error({ err }, 'Dream cycle: unexpected error');
}
```

### Logging

Dream cycle logs to `~/.nanocore/logs/` or stdout (configurable). Check nightly output for errors:

```bash
journalctl -u nanoclaw -n 50 | grep -i "dream"
```

---

## Future Improvements

- **Trend analysis:** Multi-day pattern evolution (increasing latency, cascading failures)
- **Anomaly detection:** Statistical outliers (unusually fast/slow runs)
- **Root cause linking:** Associate pain spikes with recent commits (via git blame)
- **Skill metrics:** Per-skill success rates, tool-specific patterns
- **Human-readable summaries:** "Chat responses got 30% slower this week" instead of raw scores

---

## See Also

- **Episodic Logger:** `src/episodic-logger.ts` — how events are logged
- **Vault Watcher:** `src/vault-watcher.ts` — orchestration and scheduling
- **Vault Daily Notes:** `/vault/Daily Notes/YYYY-MM-DD.md` — source material for extraction
