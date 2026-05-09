#!/usr/bin/env python3
"""Nightly vault pipeline trigger.

Sends one prompt to the vault agent at 03:15 asking it to process
yesterday's Daily Note (meetings, decisions, outcomes, sessions,
preferences). The agent's CLAUDE.md contains the actual processor
instructions; this script only fires the trigger.

Mirrors v1 vault-watcher's runNightlyPipeline().
"""
from __future__ import annotations

import argparse
import importlib.util
import logging
import re
import sys
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


send_cli_message = _load("send_cli_message", HERE / "lib" / "send_cli_message.py")

log = logging.getLogger("vault-nightly")


def _fence_for(text: str) -> str:
    """Return a backtick fence that cannot appear in `text`."""
    longest = max((len(m) for m in re.findall(r"`+", text)), default=0)
    return "`" * max(3, longest + 1)


def run(vault: Path, socket_path: Path) -> int:
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    note = vault / "Daily Notes" / f"{yesterday}.md"

    if not note.is_file():
        log.info("no daily note for %s — skipping nightly", yesterday)
        return 0

    note_text = note.read_text(encoding="utf-8", errors="replace")
    fence = _fence_for(note_text)
    prompt = (
        f"## NIGHTLY\n"
        f"date: {yesterday}\n"
        f"daily_note: Daily Notes/{yesterday}.md\n\n"
        f"full_note:\n"
        f"{fence}\n{note_text}\n{fence}\n\n"
        f"Run the nightly pipeline for this note: extract meetings, decisions, "
        f"outcomes, sessions, and update the preference ledger. See your "
        f"CLAUDE.md for the full processor instructions."
    )

    try:
        send_cli_message.send(
            channel_type="cli",
            platform_id="vault-cron",
            text=prompt,
            thread_id=f"nightly-{yesterday}",
            socket_path=socket_path,
            sender_id="cli:vault-cron",
        )
    except FileNotFoundError as e:
        log.error("CLI socket missing: %s", e)
        return 1
    except OSError as e:
        log.error("CLI socket send failed: %s", e)
        return 1
    log.info("nightly trigger sent for %s", yesterday)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--vault", default=str(Path.home() / "vault"))
    parser.add_argument(
        "--socket",
        default=str(HERE.parent / "data" / "cli.sock"),
    )
    args = parser.parse_args()

    logging.basicConfig(
        format="%(levelname)s %(name)s: %(message)s",
        level=logging.INFO,
        stream=sys.stderr,
    )
    return run(Path(args.vault), Path(args.socket))


if __name__ == "__main__":
    sys.exit(main())
