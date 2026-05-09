"""Tests for scripts/vault-weekly.py."""
from __future__ import annotations

import json
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "vault-weekly.py"


def test_weekly_sends_roll_up_prompt(tmp_vault, mock_cli_socket):
    # Populate last 7 days of daily notes.
    for n in range(1, 8):
        d = (date.today() - timedelta(days=n)).isoformat()
        (tmp_vault / "Daily Notes" / f"{d}.md").write_text(f"# {d}\n")

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(mock_cli_socket.path)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    payload = json.loads(messages[0])
    assert "## WEEKLY" in payload["text"]
    assert payload["to"]["threadId"].startswith("weekly-")
    assert payload["to"]["channelType"] == "cli"
    assert payload["to"]["platformId"] == "vault-cron"


def test_weekly_handles_missing_socket_cleanly(tmp_vault: Path, tmp_path: Path) -> None:
    from datetime import date, timedelta
    for n in range(1, 8):
        d = (date.today() - timedelta(days=n)).isoformat()
        (tmp_vault / "Daily Notes" / f"{d}.md").write_text("")

    nonexistent = tmp_path / "nope.sock"
    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(nonexistent)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 1
    assert "CLI socket" in result.stderr
    assert "Traceback" not in result.stderr


def test_weekly_prompt_includes_typed_connections_and_opus_tag(tmp_vault, mock_cli_socket):
    from datetime import date, timedelta
    for n in range(1, 8):
        d = (date.today() - timedelta(days=n)).isoformat()
        (tmp_vault / "Daily Notes" / f"{d}.md").write_text(f"# {d}\n")

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(mock_cli_socket.path)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    payload = json.loads(messages[0])
    text = payload["text"]
    assert "## Typed Connections" in text
    assert "TYPE A (same principle, different domain)" in text
    assert "TYPE B (contradictions creating tension)" in text
    assert "TYPE C (patterns across 3+ notes)" in text
    assert "TYPE D (one note answers another's question)" in text
    assert text.rstrip().endswith("#opus")


def test_weekly_accepts_explicit_iso_week_for_backfill(tmp_vault, mock_cli_socket):
    # ISO week 2026-W15: Monday 2026-04-06 .. Sunday 2026-04-12.
    from datetime import date as _date, timedelta as _td
    monday = _date(2026, 4, 6)
    for n in range(7):
        d = (monday + _td(days=n)).isoformat()
        (tmp_vault / "Daily Notes" / f"{d}.md").write_text(f"# {d}\n")

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(mock_cli_socket.path),
         "--week", "2026-W15"],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    payload = json.loads(messages[0])
    text = payload["text"]
    assert "week_start: 2026-04-06" in text
    assert "week_end: 2026-04-12" in text
    assert "Daily Notes/2026-04-06.md" in text
    assert "Daily Notes/2026-04-12.md" in text
    assert payload["to"]["threadId"] == "weekly-2026-04-12"
