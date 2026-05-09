---
name: nanoclaw-autonomous-compaction
description: Design and implement autonomous context compaction for NanoClaw groups. Integrates with existing session-capture pipeline to detect token bloat (automatic hook, /compact command, /newsession command, "that's all" trigger), escalates to Sonnet for session capture + context cleanup, generates handoff summary for next message. Use when implementing the compaction system, debugging context management, or tuning token thresholds.
compatibility: Node.js/TypeScript, NanoClaw architecture (SQLite + Docker containers), existing session-capture mechanism
---

# NanoClaw Autonomous Compaction

## Overview

Autonomous context management for NanoClaw groups running Haiku as base model with Sonnet/Opus escalation. **All session capture is Sonnet's responsibility** — Haiku never captures.

When context approaches token threshold, the system:

1. **Detects threshold** via hook (automatic) or command (`/compact`, `/newsession`, "that's all")
2. **Escalates to Sonnet** with session context + "capture and compress" instructions
3. **Sonnet captures session** using existing pipeline → `ops/sessions/YYYY-MM-DD-HH.md`
4. **Clears message history** from context
5. **Generates handoff** (optional, depends on trigger) prepended to next message
6. **Continues or pauses** based on trigger type

The nightly summary job reads session files and decides what gets promoted to vault. Compaction is transparent to Vasco unless he explicitly triggers `/compact` or `/newsession`.

---

## Architecture

### Token Flow

```
Haiku/User messages accumulate
    ↓
Token count monitored
    ↓
[Automatic] Hook detects threshold OR [Manual] user triggers /compact, /newsession, "that's all"
    ↓
Sonnet escalated with context + "save and compress" prompt
    ↓
Sonnet: 
  - Calls session-capture pipeline (same as existing)
  - Clears message history
  - Generates handoff summary
    ↓
Context cleared, handoff injected
    ↓
Next message arrives with clean context + summary
    ↓
Haiku/Sonnet continues
```

### Triggers

| Trigger | Source | Flow | Handoff? | Next |
|---------|--------|------|----------|------|
| "that's all" | Vasco | Sonnet captures + pauses | None | Wait for next message / day |
| `/compact` | Vasco | Sonnet captures + injects handoff | Yes (summary + decisions + log path) | Haiku continues with reference |
| `/newsession` | Vasco | Sonnet captures + zero injection | None | Next message pure blank slate |
| Token threshold (auto) | Hook | Sonnet captures + injects handoff | Yes (summary + decisions + log path) | Haiku continues silently |

---

## Session Capture Integration

### Existing Pipeline

NanoClaw's session-capture mechanism (from `groups/telegram_main/CLAUDE.md`):

```typescript
// Pseudocode — actual implementation in container or host
async function captureSession(options: {
  trigger: "manual" | "compaction" | "newsession";
  date: string;
  timeStart: string;
  timeEnd: string;
  durationMinutes: number;
  topics: string[];
  decisions: string[];
  filesChanged: string[];
  tasksScheduled: string[];
  summary: string;
}) {
  const filename = `/workspace/ops/sessions/${options.date}-${timeStart.slice(0, 5).replace(':', '')}.md`;
  
  const yaml = `---
date: ${options.date}
trigger: ${options.trigger}
time_start: ${options.timeStart}
time_end: ${options.timeEnd}
duration_minutes: ${options.durationMinutes}
topics: ${JSON.stringify(options.topics)}
decisions: ${JSON.stringify(options.decisions)}
files_changed: ${JSON.stringify(options.filesChanged)}
vault_entries_created: []
tasks_scheduled: ${JSON.stringify(options.tasksScheduled)}
---`;

  const body = `
## Summary
${options.summary}

## Key Decisions
${options.decisions.map(d => `- ${d}`).join('\n')}

## Files & Vault
${options.filesChanged.length > 0 ? options.filesChanged.map(f => `- ${f}`).join('\n') : 'None'}

## Follow-up Tasks
${options.tasksScheduled.length > 0 ? options.tasksScheduled.map(t => `- [ ] ${t}`).join('\n') : 'None'}

## Notes
Captured via: ${options.trigger}
`;

  await fs.writeFile(filename, yaml + body);
  await git.add("ops/sessions/");
  await git.commit(`session: ${options.date} ${options.timeStart} capture [${options.trigger}]`);
}
```

### Calling from Compaction

When token threshold detected or `/compact` triggered, Sonnet receives:

```
You are Sonnet, taking over from Haiku.

CONTEXT STATUS:
- Current tokens: [X]
- Threshold: [Y]
- Trigger: [compaction|newsession|manual]

YOUR JOB:
1. Review the session so far (the message history you see above)
2. Summarize: what was discussed, decided, changed?
3. Call the session-capture function with:
   - trigger: "compaction" (or "newsession" if /newsession)
   - summary: one paragraph of key context
   - decisions: list of decisions made
   - topics: list of main topics
   - filesChanged: any files modified
   - tasksScheduled: any tasks created
4. Generate a HANDOFF SUMMARY like:
   *Previous session summary:* [one sentence]
   *Key decisions:* [bullet list, max 3]
   *Files changed:* [list or "none"]
   *Full log available at:* /path/to/full/conversation/log

5. After capture completes, output the HANDOFF in <handoff> tags

Do not ask the user or wait for confirmation. Execute the capture and generate the handoff.
```

**Sonnet's output** includes `<handoff>` tags with the summary. This gets injected into the next message context.

---

## Hook Implementation

### Token Monitoring

Place in `src/container/monitor.ts` or equivalent:

```typescript
// Monitor token usage per group
class TokenMonitor {
  private thresholds = {
    warning: 150000,    // 150K tokens — escalate to Sonnet
    critical: 190000,   // 190K tokens — force compaction
  };

  async checkAndEscalate(groupId: string, tokenCount: number) {
    if (tokenCount > this.thresholds.critical) {
      // Force escalation
      await this.escalateToSonnet(groupId, {
        trigger: "compaction",
        tokenCount,
        severity: "critical",
      });
    } else if (tokenCount > this.thresholds.warning) {
      // Warn user, but don't force (Vasco can /compact or continue)
      // Log to vault/monitoring: "telegram_main context at 150K, escalation available"
    }
  }

  private async escalateToSonnet(groupId: string, options: {
    trigger: "compaction" | "newsession";
    tokenCount: number;
    severity: "warning" | "critical";
  }) {
    // Queue Sonnet message with escalation prompt
    const prompt = `
[ESCALATION: Context token count ${options.tokenCount} / 200K threshold]
[Trigger: ${options.trigger}]

${this.buildEscalationPrompt(options)}
`;

    await queueMessageForSonnet(groupId, prompt, {
      forceModel: "claude-sonnet-4-6",
      effort: "high",
      maxTokens: 20000,
    });
  }

  private buildEscalationPrompt(options: any): string {
    // Return the escalation prompt (see above)
  }
}
```

### When Hook Runs

- **Every message:** Check token count after processing
- **Threshold detection:** If count exceeds warning (150K), flag for next message
- **Critical detection:** If count exceeds critical (190K), force escalation on next message
- **Escalation:** On next inbound message (from user or scheduled task), route to Sonnet instead of Haiku with `trigger: "compaction"` and token count info
- **Transparent:** Sonnet captures + injects handoff silently (no explicit alert to Vasco unless he uses `/compact` command)

---

## Handoff Injection

After Sonnet captures, decide whether to inject handoff based on trigger type:

```typescript
// Next message arrives
const nextMessage = { text: "...", timestamp: "..." };

// Check most recent session file
const recentSession = await fs.readFile(
  `/workspace/ops/sessions/${todayDate}-latest.md`
);
const trigger = recentSession.match(/trigger: (\w+)/)?.[1];

if (trigger === "compaction" || trigger === "auto") {
  // Inject handoff for /compact and auto-hook triggers
  const handoff = parseHandoffFromSonnetOutput(recentSession);
  const injectedPrompt = `
[Context Cleared]

${handoff}

---

Continuing:
`;

  const contextForHaiku = [
    { role: "user", content: injectedPrompt },
    { role: "user", content: nextMessage.text },
  ];

  await sendToAgent(groupId, contextForHaiku, { model: "haiku" });
} else if (trigger === "newsession") {
  // Zero handoff — completely clean slate
  await sendToAgent(groupId, [{ role: "user", content: nextMessage.text }], { model: "haiku" });
} else if (trigger === "manual") {
  // "that's all" — paused, no continuation
  // (Wait for explicit restart)
}
```

---

## Configuration

### Token Thresholds

```typescript
const COMPACTION_CONFIG = {
  warningThreshold: 150000,   // Log warning, available for manual /compact
  criticalThreshold: 190000,  // Force escalation on next message
  maxTokensBeforeCompaction: 200000,  // Hard limit (Haiku's context window)
  sessionCaptureMinTokens: 50000,  // Only capture if session was substantial
};
```

### Model Selection

```typescript
const MODEL_CONFIG = {
  routine: "claude-haiku-4-5",       // Base model for Haiku messages
  escalation: "claude-sonnet-4-6",   // Compaction decisions
  advisor: "claude-opus-4-7",        // Strategic decisions (if called)
};
```

### Effort Levels

```typescript
const EFFORT_CONFIG = {
  haiku_routine: "low",              // Cost-sensitive
  sonnet_compaction: "high",         // Better reasoning for cleanup
  haiku_after_compact: "medium",     // Resume with balanced effort
};
```

---

## Commands

### `/compact`

**Trigger:** Vasco sends `/compact` in chat

**Behavior:**
1. Recognize the command
2. Escalate to Sonnet with context + `trigger: "compaction"`
3. Sonnet captures session to ops/sessions/
4. Sonnet generates handoff: `*Previous session:* [summary]. *Decisions:* [bullet list]. *Files:* [list]. *Full log:* [path]`
5. Clear message history
6. Inject handoff into next message context
7. Respond: `*Context compacted. Continuing clean.*`
8. Haiku continues with handoff visible (can reference full log if needed)

### `/newsession`

**Trigger:** Vasco sends `/newsession`

**Behavior:**
1. Escalate to Sonnet with context + `trigger: "newsession"`
2. Sonnet captures session to ops/sessions/
3. Clear message history
4. **Zero handoff injection** — blank slate
5. Respond: `*New session started. Previous session archived.*`
6. Next message arrives with completely clean context

### "that's all" / "é tudo por hoje"

**Trigger:** Vasco signals end of session

**Behavior:**
1. Escalate to Sonnet with context + `trigger: "manual"`
2. Sonnet captures session to ops/sessions/
3. Pause (no clearing, no reinjection — just save and stop)
4. Respond: `*Session captured.*`
5. Wait for next message or explicit restart

---

## Testing the System

### Test Case 1: Automatic Threshold Detection

```
1. Send N messages to group until token count approaches 150K
2. Monitor hook detects threshold
3. Next message escalates to Sonnet
4. Verify: Sonnet captures session, clears context, generates handoff
5. Verify: Message history is cleaned, token count reset
```

### Test Case 2: Manual `/compact` Command

```
1. Send `/compact` command
2. Verify: Escalated to Sonnet (not Haiku)
3. Verify: Session captured to ops/sessions/
4. Verify: Handoff generated and injected
5. Verify: Next user message includes handoff summary
```

### Test Case 3: Handoff Preservation

```
1. Trigger compaction (automatic or `/compact`)
2. Note full conversation log path in handoff
3. Send follow-up message referencing earlier discussion
4. Verify: Sonnet can still access full log via path if needed
5. Verify: Haiku continues with clean context but can look back
```

### Test Case 4: Session Capture Format

```
1. Trigger compaction
2. Check ops/sessions/YYYY-MM-DD-HH.md file
3. Verify: Same frontmatter structure as manual session capture
4. Verify: trigger field says "compaction"
5. Verify: Nightly summary picks it up correctly
```

---

## Integration Points

| Component | Integration | How |
|-----------|-------------|-----|
| Message queue | Token monitoring | Check token count before queuing next message |
| Container/Agent SDK | Escalation | Route to Sonnet model if escalation pending |
| Session capture | Sonnet call | Sonnet invokes existing pipeline, passes trigger type |
| Vault system | Nightly summary | Nightly job reads ops/sessions/, promotes summaries |
| User commands | Routers | `/compact`, `/newsession` recognized and trigger escalation |

---

## Monitoring & Alerts

Log to vault/monitoring:

```markdown
# Context Health Log

- **Group:** telegram_main
- **Timestamp:** 2026-04-16 20:30
- **Token count:** 145,000 / 200,000 (72%)
- **Status:** Warning threshold reached
- **Action:** Available for /compact

---

- **Timestamp:** 2026-04-16 21:00
- **Token count:** 165,000 / 200,000 (82%)
- **Status:** Critical threshold approaching
- **Action:** Escalation scheduled on next message
```

---

## Notes

- **No Vasco intervention required** for automatic compaction—it's silent unless Vasco explicitly uses `/compact` or `/newsession`
- **Session capture reuses existing pipeline**—no new code paths for capture, just plumbing for triggers
- **Nightly job remains unchanged**—it reads ops/sessions/ and promotes what's valuable to vault
- **Handoff injection is temporary**—next context compaction overwrites it, no duplication
- **Token thresholds tunable**—adjust `warningThreshold` and `criticalThreshold` based on observed group behavior
