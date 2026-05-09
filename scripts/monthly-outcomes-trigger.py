"""Monthly outcomes ritual ping — sends a Telegram message to Nando.

Schedule: 1st of every month at 09:00 Lux (cron `0 9 1 * *`).
Self-exits on any other day so the cron line is safe to leave running daily.
Message asks Vasco to reply `/monthly-outcomes` to run the analysis for the
previous month; expires silently after 48h (no nag — handled by Nando).
"""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path


def is_first_of_month(today: date | None = None) -> bool:
    today = today or date.today()
    return today.day == 1


def previous_month_token(today: date | None = None) -> str:
    today = today or date.today()
    year = today.year if today.month > 1 else today.year - 1
    month = today.month - 1 if today.month > 1 else 12
    return f"{year:04d}-{month:02d}"


def build_ping_message(prev_month: str) -> str:
    return (
        f"_Monthly outcomes ritual ready for [[Outcomes/{prev_month}]]. "
        f"Reply /monthly-outcomes to run, or skip._"
    )


def main() -> int:
    if len(sys.argv) < 2:
        print(
            "Usage: monthly-outcomes-trigger.py <TELEGRAM_CHAT_JID>",
            file=sys.stderr,
        )
        return 2

    chat_jid = sys.argv[1]

    if not is_first_of_month():
        print("Not the 1st of the month - skipping.")
        return 0

    sys.path.insert(0, str(Path(__file__).parent / "lib"))
    from send_cli_message import send  # noqa: E402

    prev = previous_month_token()
    send("telegram", chat_jid, build_ping_message(prev))
    print(f"Sent monthly outcomes ping for {prev}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
