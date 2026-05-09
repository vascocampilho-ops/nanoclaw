"""Tests for scripts/vault-nightly.py."""
from __future__ import annotations

import json
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "vault-nightly.py"


def test_nightly_sends_prompt_for_yesterday(tmp_vault, mock_cli_socket):
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    (tmp_vault / "Daily Notes" / f"{yesterday}.md").write_text(
        f"# {yesterday}\n- note\n"
    )

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(mock_cli_socket.path)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    payload = json.loads(messages[0])
    assert payload["to"]["channelType"] == "cli"
    assert payload["to"]["platformId"] == "vault-cron"
    assert payload["to"]["threadId"] == f"nightly-{yesterday}"
    assert "## NIGHTLY" in payload["text"]
    assert yesterday in payload["text"]


def test_nightly_exits_zero_when_yesterday_missing(tmp_vault, mock_cli_socket):
    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(mock_cli_socket.path)],
        capture_output=True, text=True, timeout=10,
    )
    # No crash — just a logged skip.
    assert result.returncode == 0, result.stderr
    # No message sent.
    import time as _t
    _t.sleep(0.1)
    assert mock_cli_socket.drain() == []


def test_nightly_handles_missing_socket_cleanly(tmp_vault: Path, tmp_path: Path) -> None:
    """Missing socket yields clean log, not a traceback; exits 1."""
    from datetime import date, timedelta
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    (tmp_vault / "Daily Notes" / f"{yesterday}.md").write_text(f"# {yesterday}\n")

    nonexistent = tmp_path / "nope.sock"
    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(nonexistent)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 1
    assert "CLI socket missing" in result.stderr
    assert "Traceback" not in result.stderr
