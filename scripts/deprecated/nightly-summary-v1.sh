#!/bin/bash
# Nightly conversation summarizer — uses Claude Haiku for quality extraction
# Captures both Telegram (Nando) and Claude Code (direct) sessions
set -euo pipefail

# Resolve a writable base directory. Prefer /home/claude-agent if available, otherwise fall back to workspace path
BASE_DIR=""
if [ -d "/home/claude-agent" ] && [ -w "/home/claude-agent" ]; then
  BASE_DIR="/home/claude-agent"
else
  BASE_DIR="/workspace/group/.claude-agent"
  mkdir -p "$BASE_DIR"
fi

DB="$BASE_DIR/nanoclaw/store/messages.db"
ENV_FILE="$BASE_DIR/nanoclaw/.env"
CLAUDE_PROJECTS="$BASE_DIR/.claude/projects"
DATE=$(date -u +%Y-%m-%d)
TIME=$(date -u +%H%M)
SESSIONS_DIR="$BASE_DIR/vault/Sessions"
SESSION_FILE="$SESSIONS_DIR/${DATE}-${TIME}.md"
DAILY_NOTE="$BASE_DIR/vault/Daily Notes/${DATE}.md"
LOG="$BASE_DIR/nanoclaw/groups/telegram_main/memory/summary.log"

MEMORY_DIR="$BASE_DIR/.claude/projects/-home-claude-agent/memory"
ARCHIVE_DIR="$MEMORY_DIR/archive"

mkdir -p "$SESSIONS_DIR"
mkdir -p "$ARCHIVE_DIR"

# Skip if a session already exists for this date (idempotency)
# Check if ANY session file exists for today to prevent duplicate summaries
TODAYS_SESSIONS=$(find "$SESSIONS_DIR" -maxdepth 1 -name "${DATE}-*.md" 2>/dev/null | wc -l)
if [ "$TODAYS_SESSIONS" -gt 0 ]; then
  echo "[$DATE $TIME] Session for today already exists ($TODAYS_SESSIONS files), skipping duplicate." >> "$LOG"
  exit 0
fi

# Verify claude CLI is available (uses OAuth credentials, no API key needed)
if ! command -v claude &>/dev/null; then
  echo "[$DATE] ERROR: claude CLI not found in PATH" >> "$LOG"
  exit 1
fi

# Gather all context via python3
COMBINED=$(python3 - "$DB" "$CLAUDE_PROJECTS" <<'PYEOF'
import sqlite3, sys, json, os
from datetime import datetime, timezone, timedelta

db_path = sys.argv[1]
projects_dir = sys.argv[2]
cutoff = datetime.now(timezone.utc) - timedelta(hours=25)
sections = []

# --- Telegram / Nando messages ---
try:
    con = sqlite3.connect(db_path)
    cur = con.cursor()
    cur.execute("SELECT jid FROM registered_groups WHERE folder='telegram_main' LIMIT 1")
    row = cur.fetchone()
    if row:
        jid = row[0]
        cur.execute("""
            SELECT timestamp, is_from_me, content
            FROM messages
            WHERE chat_jid=?
              AND timestamp >= datetime('now', '-24 hours')
              AND content IS NOT NULL AND content != ''
            ORDER BY timestamp ASC
        """, (jid,))
        rows = cur.fetchall()
        if rows:
            lines = []
            for ts, from_me, content in rows:
                sender = "Nando" if from_me else "Vasco"
                lines.append(f"  [{ts[11:16]}] {sender}: {content[:300]}")
            sections.append("### Telegram (Nando)\n" + "\n".join(lines))
    con.close()
except Exception as e:
    sections.append(f"### Telegram (Nando)\n  [ERROR reading DB: {e}]")

# --- Claude Code sessions ---
if os.path.isdir(projects_dir):
    cc_lines = []
    for project in os.listdir(projects_dir):
        project_path = os.path.join(projects_dir, project)
        if not os.path.isdir(project_path):
            continue
        for fname in os.listdir(project_path):
            if not fname.endswith('.jsonl'):
                continue
            fpath = os.path.join(project_path, fname)
            mtime = datetime.fromtimestamp(os.path.getmtime(fpath), tz=timezone.utc)
            if mtime < cutoff:
                continue
            try:
                with open(fpath) as f:
                    cwd_label = None
                    for line in f:
                        d = json.loads(line)
                        if d.get('isSidechain') or d.get('isMeta'):
                            continue
                        kind = d.get('type')
                        ts_raw = d.get('timestamp', '')
                        # Parse timestamp
                        try:
                            ts_dt = datetime.fromisoformat(ts_raw.replace('Z', '+00:00'))
                        except Exception:
                            continue
                        if ts_dt < cutoff:
                            continue
                        # Capture cwd from first user message for context
                        if kind == 'user' and not cwd_label:
                            cwd_label = d.get('cwd', project)
                        if kind not in ('user', 'assistant'):
                            continue
                        msg = d.get('message', {})
                        content = msg.get('content', '')
                        if isinstance(content, list):
                            text = ' '.join(
                                c.get('text', '') for c in content
                                if c.get('type') == 'text'
                            ).strip()
                        else:
                            text = str(content).strip()
                        # Skip system/command messages and tool-only turns
                        if not text or '<command' in text or text.startswith('[{'):
                            continue
                        label = "Vasco" if kind == 'user' else "Claude Code"
                        ts_str = ts_dt.strftime('%H:%M')
                        cc_lines.append(f"  [{ts_str}] {label}: {text[:300]}")
            except Exception:
                pass
    if cc_lines:
        sections.append("### Claude Code sessions\n" + "\n".join(cc_lines))

if not sections:
    print("NO_CONTENT")
else:
    print("\n\n".join(sections))
PYEOF
)

if [ -z "$COMBINED" ] || [ "$COMBINED" = "NO_CONTENT" ]; then
  echo "[$DATE] No content in last 24h, skipping." >> "$LOG"
  exit 0
fi

# Build prompt — detect dev sessions for compound-style extraction
PROMPT=$(python3 -c "
import sys

context = sys.stdin.read()

# Detect if a Claude Code dev session is present
dev_keywords = ['Edit(', 'Write(', 'git commit', 'git push', 'npm run', 'vitest', 'TypeScript', 'build failed', 'build error', 'fix:', 'bug']
is_dev_session = '### Claude Code sessions' in context and any(kw in context for kw in dev_keywords)

base_sections = '''## Decisions made
## Preferences revealed
## Projects discussed
## Tasks completed or in progress
## Open items / follow-ups
## Context worth remembering'''

dev_sections = '''
## What failed before the fix
## How to prevent this class of problem next time'''

sections = base_sections + (dev_sections if is_dev_session else '')

prompt = '''Extract structured knowledge from Vasco's last 24 hours of AI interactions.
Sources: Telegram chats with Nando (his AI chief of staff) and direct Claude Code sessions.

Output ONLY a markdown document with these sections — omit any section that has no content:

''' + sections + '''

Be concise. One bullet per item. No filler.

--- Interactions ---
''' + context

print(prompt)
" <<< "$COMBINED")

# Call claude CLI (uses OAuth credentials from Claude.ai Pro account)
SUMMARY=$(claude -p --model claude-haiku-4-5-20251001 "$PROMPT" 2>&1)
if [ $? -ne 0 ]; then
  echo "[$DATE] ERROR: claude CLI failed: $SUMMARY" >> "$LOG"
  exit 1
fi

# Write session summary file
{
  echo "# Session Summary — $DATE $TIME"
  echo ""
  echo "$SUMMARY"
} > "$SESSION_FILE"

echo "[$DATE $TIME] Session summary saved to $SESSION_FILE" >> "$LOG"

# Append wikilink to daily note's ## Sessions section
if [ -f "$DAILY_NOTE" ]; then
  SESSION_LINK="[[Sessions/${DATE}-${TIME}]]"

  # Check if link already exists (idempotency)
  if grep -qF "$SESSION_LINK" "$DAILY_NOTE"; then
    echo "[$DATE $TIME] Wikilink already in daily note, skipping." >> "$LOG"
  else
    # Check if ## Sessions section exists
    if grep -q "^## Sessions" "$DAILY_NOTE"; then
      # Section exists — append link after the header
      sed -i "/^## Sessions/a - $SESSION_LINK" "$DAILY_NOTE"
      echo "[$DATE $TIME] Appended wikilink to ## Sessions section" >> "$LOG"
    else
      # Section doesn't exist — create it at the end
      {
        echo ""
        echo "## Sessions"
        echo "- $SESSION_LINK"
      } >> "$DAILY_NOTE"
      echo "[$DATE $TIME] Created ## Sessions section and appended wikilink" >> "$LOG"
    fi
  fi

  # Discover and link sessions from /workspace/group/ops/sessions/
  NANOCLAW_SESSIONS_DIR="$BASE_DIR/nanoclaw/groups/telegram_main/ops/sessions"
  if [ -d "$NANOCLAW_SESSIONS_DIR" ]; then
    for session_file in "$NANOCLAW_SESSIONS_DIR"/*.md; do
      if [ ! -f "$session_file" ]; then continue; fi

      # Extract filename (YYYY-MM-DD-HHMM.md)
      session_name=$(basename "$session_file")
      session_date=$(echo "$session_name" | cut -d'-' -f1-3)

      # Only link sessions from today
      if [ "$session_date" = "$DATE" ]; then
        session_link="[[Sessions/$session_name]]"

        # Check if already linked
        if ! grep -qF "$session_link" "$DAILY_NOTE"; then
          # Append to Sessions section
          if grep -q "^## Sessions" "$DAILY_NOTE"; then
            sed -i "/^## Sessions/a - $session_link" "$DAILY_NOTE"
            echo "[$DATE] Linked session: $session_name" >> "$LOG"
          fi
        fi
      fi
    done
  fi
else
  echo "[$DATE $TIME] WARNING: Daily note not found at $DAILY_NOTE" >> "$LOG"
fi

# --- MEMORY.md Bridge: promote durable insights from session ---
MEMORY_FILE="$BASE_DIR/.claude/projects/-home-claude-agent/memory/MEMORY.md"

if [ -f "$MEMORY_FILE" ] && [ -f "$SESSION_FILE" ]; then
  echo "[$DATE $TIME] Running MEMORY.md bridge..." >> "$LOG"

  BRIDGE_OUTPUT=$(python3 -c "
import sys

memory = open('$MEMORY_FILE').read()
session = open('$SESSION_FILE').read()

prompt = '''You are updating a persistent memory file with new insights from a session summary.

Current MEMORY.md:
''' + memory + '''

Session summary:
''' + session + '''

Extract items from the session summary that are NOT already in MEMORY.md and represent durable knowledge: user preferences, project state changes, bugs found/fixed, key decisions, configuration changes.

Rules:
- If nothing genuinely new: output exactly NOTHING_NEW
- Otherwise: output only the new markdown to append. Use the same section structure as MEMORY.md. One concise bullet per item.
- Do not repeat or paraphrase anything already in MEMORY.md.
- Do not output explanations, preamble, or commentary.'''

print(prompt)
" | claude -p --model claude-haiku-4-5-20251001 2>/dev/null) || true

  if [ -n "$BRIDGE_OUTPUT" ] && [ "$BRIDGE_OUTPUT" != "NOTHING_NEW" ]; then
    {
      echo ""
      echo "<!-- bridge: $DATE $TIME -->"
      echo "$BRIDGE_OUTPUT"
    } >> "$MEMORY_FILE"
    echo "[$DATE $TIME] MEMORY.md bridge: appended new insights" >> "$LOG"
  else
    echo "[$DATE $TIME] MEMORY.md bridge: nothing new" >> "$LOG"
  fi
fi

# --- Memory Resolution Detector: flag resolved entries for archiving ---
if [ -f "$SESSION_FILE" ]; then
  python3 - "$MEMORY_DIR" "$SESSION_FILE" <<'RESEOF' >> "$LOG" 2>&1 || true
import os, sys, re, json, subprocess

memory_dir, session_file = sys.argv[1], sys.argv[2]
session = open(session_file).read()

# Collect active/deferred memory files
candidates = []
for fname in sorted(os.listdir(memory_dir)):
    if not fname.endswith('.md') or fname == 'MEMORY.md':
        continue
    fpath = os.path.join(memory_dir, fname)
    try:
        content = open(fpath).read()
    except Exception:
        continue
    if re.search(r'^status:\s*(active|deferred)', content, re.MULTILINE):
        candidates.append((fname, fpath, content))

if not candidates:
    print('[resolution] No active/deferred entries to check')
    sys.exit(0)

entries_text = '\n\n'.join(f'FILE: {fname}\n{content[:600]}' for fname, fpath, content in candidates)

prompt = f"""Scan a session summary for evidence that tracked memory entries have been resolved.

Memory entries:
{entries_text}

Session summary:
{session}

For each memory entry, check if the session contains clear evidence it is:
- Completed, fixed, or resolved
- Cancelled or decided against
- Superseded by a newer approach
- Explicitly dismissed or no longer relevant

Be conservative — only flag entries with clear evidence, not just passing mentions.

Output ONLY a JSON array of filenames to archive, e.g.: ["project_foo.md"]
If nothing qualifies, output: []"""

result = subprocess.run(
    ['claude', '-p', '--model', 'claude-haiku-4-5-20251001', prompt],
    capture_output=True, text=True
)
if result.returncode != 0:
    print(f'[resolution] Claude call failed: {result.stderr[:200]}')
    sys.exit(0)

output = result.stdout.strip()
try:
    to_archive = json.loads(output)
except Exception:
    match = re.search(r'\[.*?\]', output, re.DOTALL)
    to_archive = json.loads(match.group()) if match else []

for fname in to_archive:
    fpath = os.path.join(memory_dir, fname)
    if not os.path.exists(fpath):
        continue
    content = open(fpath).read()
    if re.search(r'^status:', content, re.MULTILINE):
        new_content = re.sub(r'^status:.*$', 'status: archived', content, flags=re.MULTILINE)
    else:
        new_content = re.sub(r'^(---\n)', r'\1status: archived\n', content, count=1)
    open(fpath, 'w').write(new_content)
    print(f'[resolution] Flagged for archive: {fname}')

if not to_archive:
    print('[resolution] Nothing to archive')
RESEOF
fi

# --- Memory GC: archive entries marked status: archived ---
python3 - "$MEMORY_DIR" "$ARCHIVE_DIR" "$MEMORY_FILE" <<'GCEOF'
import os, sys, re, shutil

memory_dir, archive_dir, memory_index = sys.argv[1], sys.argv[2], sys.argv[3]

for fname in os.listdir(memory_dir):
    if not fname.endswith('.md') or fname in ('MEMORY.md',):
        continue
    fpath = os.path.join(memory_dir, fname)
    try:
        content = open(fpath).read()
    except Exception:
        continue
    # Check for status: archived in frontmatter
    if re.search(r'^status:\s*archived', content, re.MULTILINE):
        dest = os.path.join(archive_dir, fname)
        shutil.move(fpath, dest)
        print(f'Archived: {fname}')
        # Remove pointer from MEMORY.md
        try:
            idx = open(memory_index).read()
            # Remove lines containing a link to this file (not the archive section)
            lines = idx.splitlines(keepends=True)
            slug = fname[:-3]  # strip .md
            new_lines = [l for l in lines if slug not in l or 'archive/' in l]
            if new_lines != lines:
                open(memory_index, 'w').write(''.join(new_lines))
                print(f'Removed MEMORY.md pointer for {fname}')
        except Exception as e:
            print(f'Warning: could not update MEMORY.md for {fname}: {e}')
GCEOF

echo "[$DATE $TIME] Memory GC complete" >> "$LOG"

# --- Dream Cycle: Consolidate episodic memory ---
echo "[$DATE $TIME] Running dream cycle..." >> "$LOG"

# Get the project root
PROJECT_ROOT=$(cd /home/claude-agent/nanoclaw && pwd)
cd "$PROJECT_ROOT"

# Run dream cycle for each group
for group_dir in groups/*/; do
  group_name=$(basename "$group_dir")
  if [ -f "groups/$group_name/memory/episodic.jsonl" ]; then
    echo "[$DATE $TIME] Dream cycle for group: $group_name" >> "$LOG"
    python3 scripts/dream-cycle.py "$group_name" 2>> "$LOG"
  fi
done

# Commit dream cycle results
if git diff --quiet HEAD -- vault/Dream\ Cycles/ groups/*/memory/skill-rewrites-needed.md 2>/dev/null; then
  echo "[$DATE $TIME] No dream cycle changes to commit" >> "$LOG"
else
  git add vault/Dream\ Cycles/ groups/*/memory/skill-rewrites-needed.md 2>/dev/null
  git commit -m "dream: $(date +%Y-%m-%d) consolidation" 2>> "$LOG"
  echo "[$DATE $TIME] Dream cycle committed" >> "$LOG"
fi
