#!/usr/bin/env python3
"""Weekly vault intelligence trigger.

Runs Sunday morning. Sends one prompt covering the prior 7 days of
Daily Notes. The agent's CLAUDE.md has the full roll-up instructions.

Mirrors v1 vault-watcher's runWeeklyIntelligencePipeline().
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

log = logging.getLogger("vault-weekly")

_ISO_WEEK_RE = re.compile(r"^(\d{4})-W(\d{2})$")


def _resolve_week(week: str | None) -> tuple[date, date]:
    """Return (week_start, week_end) for the given ISO week token, or
    the rolling-7-day window ending today if week is None."""
    if week is None:
        today = date.today()
        return today - timedelta(days=7), today
    m = _ISO_WEEK_RE.match(week)
    if not m:
        raise ValueError(f"--week must be YYYY-Www (got {week!r})")
    year, wk = int(m.group(1)), int(m.group(2))
    monday = date.fromisocalendar(year, wk, 1)
    return monday, monday + timedelta(days=6)


def run(vault: Path, socket_path: Path, week: str | None = None) -> int:
    week_start, week_end = _resolve_week(week)
    start = week_start.isoformat()
    end = week_end.isoformat()

    daily_refs: list[str] = []
    if week is None:
        # Rolling 7-day window: yesterday back to 7 days ago.
        for n in range(1, 8):
            d = (date.today() - timedelta(days=n)).isoformat()
            if (vault / "Daily Notes" / f"{d}.md").is_file():
                daily_refs.append(f"- Daily Notes/{d}.md")
    else:
        # Explicit ISO week: Monday..Sunday inclusive.
        for n in range(7):
            d = (week_start + timedelta(days=n)).isoformat()
            if (vault / "Daily Notes" / f"{d}.md").is_file():
                daily_refs.append(f"- Daily Notes/{d}.md")

    perspectives_file = f"vault/Nando/perspectives-{end}-weekly.md"
    today_daily = f"vault/Daily Notes/{date.today().isoformat()}.md"

    prompt = (
        f"## WEEKLY\n"
        f"week_start: {start}\n"
        f"week_end: {end}\n\n"
        f"covered_notes:\n"
        + "\n".join(daily_refs)
        + "\n\n"
        f"Produce the weekly intelligence roll-up across the above daily "
        f"notes. See your CLAUDE.md for roll-up format + destination.\n\n"
        f"**Required execution order (do not skip or reorder):**\n\n"
        f"1. Write the full roll-up to `{perspectives_file}`.\n"
        f"2. Verify the file exists on disk (Bash: `ls {perspectives_file}`).\n"
        f"3. ONLY after step 2 succeeds, append the line "
        f"`→ [[Nando/perspectives-{end}-weekly]]` to today's daily note "
        f"(`{today_daily}`) under the `## Nando's Questions` section.\n"
        f"4. If step 1 or 2 fails, do NOT append the marker. Instead reply "
        f"with `WEEKLY-FAILED: <one-line reason>` so the failure is visible.\n\n"
        f"**Optional final section** (best effort — omit cleanly if you "
        f"cannot meet the bar; do not let this block file write):\n\n"
        f"After the \"Open questions\" section, you MAY add:\n\n"
        f"## Typed Connections\n\n"
        f"3-5 connections across the notes that would genuinely surprise "
        f"Vasco. Format each:\n\n"
        f"### N. <bridge sentence>\n"
        f"**Type:** A (same principle, different domain) | B (contradiction) "
        f"| C (pattern across 3+ notes) | D (one note answers another)\n"
        f"**Bridge:** <≤25 words on why they connect>\n"
        f"**Sources:** `[[link]]` per source\n"
        f"**Hook:** <one-line content angle>\n\n"
        f"If fewer than 3 meet the bar, include only those. If zero, "
        f"OMIT the section entirely (don't add an empty header).\n\n"
        f"#opus"
    )

    try:
        send_cli_message.send(
            channel_type="cli",
            platform_id="vault-cron",
            text=prompt,
            thread_id=f"weekly-{end}",
            socket_path=socket_path,
            sender_id="cli:vault-cron",
        )
    except FileNotFoundError as e:
        log.error("CLI socket missing: %s", e)
        return 1
    except OSError as e:
        log.error("CLI socket send failed: %s", e)
        return 1
    log.info("weekly trigger sent for week ending %s", end)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--vault", default=str(Path.home() / "vault"))
    parser.add_argument(
        "--socket",
        default=str(HERE.parent / "data" / "cli.sock"),
    )
    parser.add_argument(
        "--week",
        default=None,
        help="ISO week token YYYY-Www (e.g. 2026-W15) for back-fill; "
             "default = rolling 7 days ending today",
    )
    args = parser.parse_args()

    logging.basicConfig(
        format="%(levelname)s %(name)s: %(message)s",
        level=logging.INFO,
        stream=sys.stderr,
    )
    return run(Path(args.vault), Path(args.socket), week=args.week)


if __name__ == "__main__":
    sys.exit(main())
