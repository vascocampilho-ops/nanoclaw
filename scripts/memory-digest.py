"""
Memory Digest — weekly review of unresolved memory entries
Drops a Telegram message listing active/deferred entries so Vasco can give feedback.
Schedule: weekly (e.g. Sunday 09:00)
"""

import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path


MEMORY_DIR = Path.home() / ".claude/projects/-home-claude-agent/memory"
STATUS_RE = re.compile(r'^status:\s*(\S+)', re.MULTILINE)
CREATED_RE = re.compile(r'^created:\s*(\S+)', re.MULTILINE)
NAME_RE = re.compile(r'^name:\s*(.+)', re.MULTILINE)
TYPE_RE = re.compile(r'^type:\s*(\S+)', re.MULTILINE)
DESC_RE = re.compile(r'^description:\s*(.+)', re.MULTILINE)

TYPE_EMOJI = {
    'project': '📌',
    'feedback': '💬',
    'reference': '🔗',
    'user': '👤',
}


def read_memory_files():
    entries = []
    for path in sorted(MEMORY_DIR.glob("*.md")):
        if path.name == "MEMORY.md":
            continue
        try:
            content = path.read_text()
        except Exception:
            continue

        status_m = STATUS_RE.search(content)
        status = status_m.group(1) if status_m else "active"
        if status == "archived":
            continue

        name_m = NAME_RE.search(content)
        type_m = TYPE_RE.search(content)
        desc_m = DESC_RE.search(content)
        created_m = CREATED_RE.search(content)

        entries.append({
            "file": path.name,
            "name": name_m.group(1).strip() if name_m else path.stem,
            "type": type_m.group(1) if type_m else "unknown",
            "description": desc_m.group(1).strip() if desc_m else "",
            "created": created_m.group(1) if created_m else "unknown",
            "status": status,
        })

    return entries


def format_digest(entries):
    if not entries:
        return None

    today = datetime.now().strftime("%Y-%m-%d")
    lines = [
        f"*Memory digest — {today}*",
        f"_{len(entries)} unresolved entr{'y' if len(entries) == 1 else 'ies'}_",
        "",
    ]

    # Group by type
    by_type = {}
    for e in entries:
        by_type.setdefault(e["type"], []).append(e)

    for type_name, group in sorted(by_type.items()):
        emoji = TYPE_EMOJI.get(type_name, "•")
        lines.append(f"{emoji} *{type_name.capitalize()}*")
        for e in group:
            status_tag = f" _{e['status']}_" if e["status"] != "active" else ""
            age = f"  `{e['created']}`" if e["created"] != "unknown" else ""
            lines.append(f"• {e['name']}{status_tag}{age}")
            if e["description"]:
                lines.append(f"  _{e['description'][:120]}_")
        lines.append("")

    lines.append("_Reply to drop, resolve, or defer any of these._")
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: memory-digest.py <TELEGRAM_CHAT_JID>")
        sys.exit(1)

    chat_jid = sys.argv[1]

    entries = read_memory_files()
    text = format_digest(entries)

    if not text:
        print("No unresolved entries — skipping digest.")
        sys.exit(0)

    sys.path.insert(0, str(Path(__file__).parent / "lib"))
    from send_cli_message import send

    send("telegram", chat_jid, text)
    print("Sent memory digest")
