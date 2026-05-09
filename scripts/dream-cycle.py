#!/usr/bin/env python3
"""
Dream Cycle: Consolidate episodic memory into semantic lessons
Runs nightly to promote high-salience patterns and flag failing skills
"""

import json
import sys
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from collections import defaultdict
import subprocess

def salience_score(entry, current_time=None):
    """
    Score an episodic entry for salience.
    Formula: (10 - age_days*0.3) * (pain/10) * (importance/10) * min(recurrence, 3)
    """
    if current_time is None:
        current_time = datetime.now(timezone.utc)

    try:
        entry_time = datetime.fromisoformat(entry['timestamp'])
        age_days = (current_time - entry_time).days
    except Exception:
        age_days = 0

    age_factor = max(10 - age_days * 0.3, 1)
    pain_factor = entry.get('pain_score', 5) / 10.0
    importance_factor = entry.get('importance', 5) / 10.0
    recurrence = min(entry.get('recurrence_count', 1), 3)

    return age_factor * pain_factor * importance_factor * recurrence

def read_episodic_log(episodic_path):
    """Read all entries from episodic.jsonl"""
    entries = []
    if not os.path.exists(episodic_path):
        return entries

    try:
        with open(episodic_path, 'r') as f:
            for line in f:
                if line.strip():
                    entries.append(json.loads(line))
    except Exception as e:
        print(f"Warning: Failed to read episodic log: {e}", file=sys.stderr)

    return entries

def cluster_by_pattern(entries, days_back=7):
    """Cluster entries by action type and outcome"""
    cutoff = datetime.now(timezone.utc) - timedelta(days=days_back)
    patterns = defaultdict(list)

    for entry in entries:
        try:
            entry_time = datetime.fromisoformat(entry['timestamp'])
            if entry_time < cutoff:
                continue
        except Exception:
            continue

        # Cluster by action_type + outcome
        key = f"{entry.get('action_type', 'unknown')}::{entry.get('outcome', 'unknown')}"
        patterns[key].append(entry)

    # Add recurrence count to each entry
    for pattern_key, pattern_entries in patterns.items():
        for entry in pattern_entries:
            entry['recurrence_count'] = len(pattern_entries)

    return patterns

def promote_high_salience(patterns, threshold=5.0):
    """Find patterns with salience >= threshold"""
    promotable = []

    for pattern_key, pattern_entries in patterns.items():
        if not pattern_entries:
            continue
        # Score the pattern using its first entry (all have same recurrence_count)
        score = salience_score(pattern_entries[0])
        if score >= threshold:
            # Promote the entire pattern, not individual entries
            promotable.append((pattern_key, pattern_entries, score))

    # Sort by score descending
    promotable.sort(key=lambda x: x[2], reverse=True)
    return promotable

def count_failures_by_skill(entries, days_back=14, threshold=3):
    """Count recent failures per skill"""
    cutoff = datetime.now(timezone.utc) - timedelta(days=days_back)
    skill_failures = defaultdict(int)
    skill_last_failure = defaultdict(str)

    for entry in entries:
        try:
            entry_time = datetime.fromisoformat(entry['timestamp'])
            if entry_time < cutoff:
                continue
        except Exception:
            continue

        if entry.get('outcome') == 'error':
            # Extract skill name from action_type if available
            action = entry.get('action_type', 'unknown')
            skill_failures[action] += 1
            skill_last_failure[action] = entry['timestamp'][:10]

    # Filter to those meeting threshold
    return {skill: count for skill, count in skill_failures.items() if count >= threshold}

def write_vault_dream_log(promotable, vault_path, group_folder):
    """Write dream cycle summary to vault"""
    os.makedirs(vault_path, exist_ok=True)

    date_str = datetime.now().strftime('%Y-%m-%d')
    dream_file = os.path.join(vault_path, f'{date_str}-{group_folder}.md')

    lines = [
        f'# Dream Cycle — {date_str}',
        f'Group: `{group_folder}`',
        f'Generated: {datetime.now().isoformat()}',
        '',
        f'## Summary',
        f'- Patterns promoted: {len(promotable)}',
        '',
    ]

    if promotable:
        lines.extend([
            '## Promoted Patterns',
            '',
        ])
        for pattern_key, entries, score in promotable:
            action, outcome = pattern_key.split('::')
            lines.append(f'### {action} ({outcome})')
            lines.append(f'- **Score:** {score:.1f}')
            lines.append(f'- **Frequency:** {len(entries)} occurrences')
            lines.append(f'- **Pain:** {entries[0].get("pain_score", 5)}/10')
            # Show sample reflections
            reflections = set(e.get("reflection", "N/A") for e in entries[:3])
            lines.append(f'- **Examples:**')
            for reflection in reflections:
                lines.append(f'  - {reflection}')
            lines.append('')

    try:
        with open(dream_file, 'w') as f:
            f.write('\n'.join(lines))
        print(f'Wrote dream log to {dream_file}')
    except Exception as e:
        print(f"Warning: Failed to write dream log: {e}", file=sys.stderr)

def write_skill_rewrites_needed(failing_skills, memory_path):
    """Write flagged skills to memory file"""
    os.makedirs(memory_path, exist_ok=True)
    rewrites_file = os.path.join(memory_path, 'skill-rewrites-needed.md')

    if not failing_skills:
        # Clear the file if no skills failing
        try:
            if os.path.exists(rewrites_file):
                os.remove(rewrites_file)
        except Exception:
            pass
        return

    lines = [
        '# Skills Flagged for Rewrite',
        f'Updated: {datetime.now().isoformat()}',
        '',
    ]

    for skill, failure_count in sorted(failing_skills.items()):
        lines.append(f'- **{skill}** (failures: {failure_count}, review needed)')

    try:
        with open(rewrites_file, 'w') as f:
            f.write('\n'.join(lines))
        print(f'Wrote skill rewrites to {rewrites_file}')
    except Exception as e:
        print(f"Warning: Failed to write skill rewrites: {e}", file=sys.stderr)

def run_dream_cycle(group_folder, backfill=False):
    """Main dream cycle logic"""
    print(f'[Dream Cycle] Processing group: {group_folder}' + (' (backfill mode)' if backfill else ''))

    # Resolve paths
    group_path = os.path.join(os.getcwd(), 'groups', group_folder)
    memory_path = os.path.join(group_path, 'memory')
    episodic_path = os.path.join(memory_path, 'episodic.jsonl')
    vault_path = os.path.join(os.getcwd(), 'ops', 'dream-cycles')

    # Read episodic log
    entries = read_episodic_log(episodic_path)
    print(f'[Dream Cycle] Read {len(entries)} episodic entries')

    if not entries:
        print('[Dream Cycle] No entries to process, skipping')
        return

    # Cluster & score (use larger window for backfill)
    window_days = 365 if backfill else 7
    patterns = cluster_by_pattern(entries, days_back=window_days)
    print(f'[Dream Cycle] Found {len(patterns)} patterns in last {window_days} days')

    # Promote high-salience
    promotable = promote_high_salience(patterns, threshold=5.0)
    print(f'[Dream Cycle] Promoting {len(promotable)} high-salience patterns (score >= 5.0)')

    # Find failing skills (use larger window for backfill)
    failure_window = 365 if backfill else 14
    failing_skills = count_failures_by_skill(entries, days_back=failure_window, threshold=3)
    print(f'[Dream Cycle] Flagged {len(failing_skills)} skills with 3+ failures')

    # Write outputs
    write_vault_dream_log(promotable, vault_path, group_folder)
    write_skill_rewrites_needed(failing_skills, memory_path)

    return len(promotable), len(failing_skills)

def git_commit_dream(promoted_count, flagged_count):
    """Commit dream cycle results to git"""
    try:
        subprocess.run(['git', 'add', 'ops/dream-cycles/', 'groups/*/memory/skill-rewrites-needed.md'],
                      cwd=os.getcwd(), check=False)
        msg = f'dream: promoted {promoted_count} patterns, flagged {flagged_count} skills'
        subprocess.run(['git', 'commit', '-m', msg],
                      cwd=os.getcwd(), check=False)
        print(f'[Dream Cycle] Committed: {msg}')
    except Exception as e:
        print(f"Warning: Failed to commit dream cycle: {e}", file=sys.stderr)

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print('Usage: dream-cycle.py <group_folder> [--backfill] [--commit]')
        sys.exit(1)

    group_folder = sys.argv[1]
    backfill = '--backfill' in sys.argv
    promoted, flagged = run_dream_cycle(group_folder, backfill=backfill)

    # Optionally commit (only if called with --commit flag)
    if '--commit' in sys.argv:
        git_commit_dream(promoted, flagged)
