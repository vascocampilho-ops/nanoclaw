"""
Preference Digest — weekly review of preference ledger entries.
Surfaces entries with count >= 5 (elevation candidates) and contradicted entries.
Schedule: Sundays 09:05 alongside memory digest.
"""

import json
import os
import sys
from datetime import datetime
from pathlib import Path

LEDGER_PATH = Path(__file__).parent.parent / "groups/telegram_main/preference-ledger.json"
ELEVATION_THRESHOLD = 5


def load_ledger():
    if not LEDGER_PATH.exists():
        return []
    return json.loads(LEDGER_PATH.read_text())


def format_digest(entries):
    if not entries:
        return None

    to_elevate = [
        e for e in entries
        if e["status"] == "active" and e["count"] >= ELEVATION_THRESHOLD
    ]
    contradicted = [
        e for e in entries
        if e["status"] == "contradicted"
    ]

    if not to_elevate and not contradicted:
        return None

    today = datetime.now().strftime("%Y-%m-%d")
    lines = [f"*Preference digest — {today}*", ""]

    if to_elevate:
        lines.append("*Preferences to elevate* (5+ observations):")
        for e in to_elevate:
            lines.append(f'• "{e["statement"]}" — {e["count"]}× → {e["target_doc"]}')
        lines.append("")

    if contradicted:
        lines.append("*Contradictions to resolve:*")
        for e in contradicted:
            main = f'"{e["statement"]}" ({e["count"]}×)'
            contradictions = e.get("contradictions", [])
            if not contradictions:
                lines.append(f'• {main} _(no contradiction detail recorded)_')
            else:
                for c in contradictions:
                    lines.append(f'• {main} ↔ "{c["observed"]}" ({c["session"]})')
                    if c.get("context"):
                        lines.append(f'  _Context: {c["context"]}_')
        lines.append("")

    lines.append(
        "_Reply per item: *elevate* / *skip* / *deprecate* / *edge case* / "
        "*shift* / *merge: [new wording]*_"
    )
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: preference-digest.py <TELEGRAM_CHAT_JID>")
        sys.exit(1)

    chat_jid = sys.argv[1]

    entries = load_ledger()
    text = format_digest(entries)

    if not text:
        print("No entries to surface — skipping digest.")
        sys.exit(0)

    sys.path.insert(0, str(Path(__file__).parent / "lib"))
    from send_cli_message import send

    send("telegram", chat_jid, text)
    print("Sent preference digest")
