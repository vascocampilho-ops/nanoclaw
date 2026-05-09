"""
Monthly vault intelligence trigger — sends a task message to Nando via IPC.
Nando (telegram_main agent) then runs the vault intelligence job.
Schedule: first Sunday of each month, 10:00.
"""

import json
import os
import sys
from datetime import datetime
from pathlib import Path


def is_first_sunday_of_month():
    today = datetime.now()
    return today.weekday() == 6 and today.day <= 7


def build_task_message():
    today = datetime.now().strftime("%Y-%m-%d")
    return f"""[Monthly vault intelligence job — {today}]

Run the monthly vault intelligence scan:

1. Read all vault/Sessions/ files from the past 30 days
2. Read all Zettelkasten/ notes modified in the past month
3. Read all Projects/ files for open or recently active projects
4. Surface (max 5 items per category):
   - Emerging themes — concepts appearing in 3+ sessions not yet in a Map or Zettelkasten note
   - Stalled projects — mentioned in 3+ sessions/daily notes with no recent progress marker
   - Unsaid patterns — recurrent observations in captures not yet formalised
5. Write Nando/perspectives-{today}-monthly.md
6. Append wikilink to today's daily note ## Nando outputs section
7. Reply here with a 3-sentence summary

If nothing genuinely interesting is found, say so briefly. Do not generate generic observations."""


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: monthly-vault-trigger.py <TELEGRAM_CHAT_JID>")
        sys.exit(1)

    chat_jid = sys.argv[1]

    if not is_first_sunday_of_month():
        print("Not the first Sunday of the month — skipping.")
        sys.exit(0)

    sys.path.insert(0, str(Path(__file__).parent / "lib"))
    from send_cli_message import send

    send("telegram", chat_jid, build_task_message())
    print("Sent monthly vault trigger")
