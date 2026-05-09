"""Tests for scripts/vault-scan.py — parser + scan + send loop."""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import time
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "vault-scan.py"


def _load_script():
    """Load the script as a module for in-process unit testing of parser."""
    spec = importlib.util.spec_from_file_location("vault_scan", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["vault_scan"] = mod
    spec.loader.exec_module(mod)
    return mod


def _run(vault: Path, sock_path: Path, state_db: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [
            sys.executable, str(SCRIPT),
            "--vault", str(vault),
            "--socket", str(sock_path),
            "--state-db", str(state_db),
        ],
        capture_output=True,
        text=True,
        timeout=10,
    )


# --- Parser unit tests --------------------------------------------------

def test_parser_detects_plain_nando_line() -> None:
    mod = _load_script()
    lines = list(mod.find_jobs_in_text(
        "## Notes\n@Nando draft follow-up to Alexandra\nother text\n"
    ))
    assert len(lines) == 1
    assert lines[0].kind == "assignment"
    assert "Alexandra" in lines[0].instruction


def test_parser_detects_checkbox_nando_line() -> None:
    mod = _load_script()
    lines = list(mod.find_jobs_in_text(
        "- [ ] @Nando prepare one-pager on RAMP\n"
    ))
    assert len(lines) == 1
    assert lines[0].kind == "assignment"


def test_parser_ignores_already_processed_line() -> None:
    mod = _load_script()
    lines = list(mod.find_jobs_in_text(
        "- [x] @Nando prepare one-pager → [[Nando/2026-04-20-one-pager]]\n"
    ))
    assert lines == []


def test_parser_detects_plan_command() -> None:
    mod = _load_script()
    lines = list(mod.find_jobs_in_text("/plan launch RAMP beta next month\n"))
    assert len(lines) == 1
    assert lines[0].kind == "plan"


def test_parser_detects_perspectives_command() -> None:
    mod = _load_script()
    lines = list(mod.find_jobs_in_text("/perspectives hiring vs contracting\n"))
    assert len(lines) == 1
    assert lines[0].kind == "perspectives"


def test_parser_ignores_unrelated_text() -> None:
    mod = _load_script()
    lines = list(mod.find_jobs_in_text("Just a regular note line.\n"))
    assert lines == []


def test_parser_accepts_line_with_wikilink_not_as_marker() -> None:
    """A @Nando line that mentions a wikilink mid-text is NOT a processed marker."""
    mod = _load_script()
    lines = list(mod.find_jobs_in_text(
        "- [ ] @Nando check the → [[Projects/RAMP]] reference in the notebook\n"
    ))
    assert len(lines) == 1
    assert lines[0].kind == "assignment"


def test_parser_writeback_marker_must_be_end_of_line() -> None:
    """A line is only 'processed' when → [[path]] sits at the end."""
    mod = _load_script()
    # End-of-line marker — processed.
    lines = list(mod.find_jobs_in_text(
        "- [x] @Nando foo → [[Nando/2026-04-24-foo]]\n"
    ))
    assert lines == []
    # Trailing whitespace still counts as processed.
    lines = list(mod.find_jobs_in_text(
        "- [x] @Nando foo → [[Nando/2026-04-24-foo]]   \n"
    ))
    assert lines == []


def test_parser_skips_checked_nando_without_marker() -> None:
    """[x] @Nando without writeback marker is an anomaly — skip."""
    mod = _load_script()
    lines = list(mod.find_jobs_in_text(
        "- [x] @Nando forgot to write back\n"
    ))
    assert lines == []


def test_parser_skips_empty_instructions() -> None:
    """Lines with no instruction body are skipped."""
    mod = _load_script()
    # Bare @Nando: with no body.
    assert list(mod.find_jobs_in_text("@Nando:\n")) == []
    # /plan with no body.
    assert list(mod.find_jobs_in_text("/plan \n")) == []
    # /perspectives with no body.
    assert list(mod.find_jobs_in_text("/perspectives\n")) == []


# --- End-to-end subprocess tests ---------------------------------------

def test_scan_sends_message_for_new_nando_line(tmp_vault, mock_cli_socket):
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando draft follow-up\n")

    result = _run(tmp_vault, mock_cli_socket.path, tmp_vault / "state.db")
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    payload = json.loads(messages[0])
    assert payload["to"]["channelType"] == "cli"
    assert payload["to"]["platformId"] == "vault-cron"
    assert "## ASSIGNMENT" in payload["text"]
    assert "draft follow-up" in payload["text"]


def test_scan_skips_already_processed_lines(tmp_vault, mock_cli_socket):
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text(
        "- [x] @Nando old job → [[Nando/2026-04-20-old-job]]\n"
        "- [ ] @Nando new job\n"
    )

    result = _run(tmp_vault, mock_cli_socket.path, tmp_vault / "state.db")
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    # Let any stray extras settle, then verify none arrived.
    time.sleep(0.1)
    assert mock_cli_socket.drain() == []
    assert "new job" in json.loads(messages[0])["text"]


def test_scan_skips_archive_subfolder(tmp_vault, mock_cli_socket):
    archived = tmp_vault / "Daily Notes" / "Archive" / "2020-01-01.md"
    archived.write_text("- [ ] @Nando ancient job\n")

    result = _run(tmp_vault, mock_cli_socket.path, tmp_vault / "state.db")
    assert result.returncode == 0, result.stderr

    # No messages expected.
    time.sleep(0.2)
    assert mock_cli_socket.drain() == []


def test_scan_walks_projects_directory(tmp_vault, mock_cli_socket):
    proj = tmp_vault / "Projects" / "RAMP.md"
    proj.write_text("## Tasks\n- [ ] @Nando write exec summary\n")

    result = _run(tmp_vault, mock_cli_socket.path, tmp_vault / "state.db")
    assert result.returncode == 0, result.stderr

    messages = mock_cli_socket.wait_for(1, timeout=2.0)
    assert "exec summary" in json.loads(messages[0])["text"]


def test_scan_dedupes_across_runs(tmp_vault, mock_cli_socket):
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando ongoing job\n")
    state_db = tmp_vault / "state.db"

    # First 3 runs should each submit.
    for _ in range(3):
        result = _run(tmp_vault, mock_cli_socket.path, state_db)
        assert result.returncode == 0, result.stderr

    msgs = mock_cli_socket.wait_for(3, timeout=3.0)
    assert len(msgs) == 3

    # 4th run blocked by dedup — no new message.
    result = _run(tmp_vault, mock_cli_socket.path, state_db)
    assert result.returncode == 0, result.stderr
    time.sleep(0.2)
    assert mock_cli_socket.drain() == []


def test_scan_clears_dedup_when_line_has_writeback_marker(tmp_vault, mock_cli_socket):
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando foo\n")
    state_db = tmp_vault / "state.db"

    _run(tmp_vault, mock_cli_socket.path, state_db)
    msgs = mock_cli_socket.wait_for(1, timeout=2.0)
    assert len(msgs) == 1

    # Simulate agent writeback.
    daily.write_text("- [x] @Nando foo → [[Nando/2026-04-24-foo]]\n")
    _run(tmp_vault, mock_cli_socket.path, state_db)
    # No new submit — line is processed.
    time.sleep(0.2)
    assert mock_cli_socket.drain() == []


def test_scan_handles_missing_socket_cleanly_and_does_not_record_submit(tmp_vault, tmp_path: Path):
    """Missing socket: scan logs per-job error, exits 0, does NOT burn dedup count."""
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando test\n")
    state_db = tmp_vault / "state.db"
    nonexistent = tmp_path / "nope.sock"

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(nonexistent),
         "--state-db", str(state_db)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert "CLI socket missing" in result.stderr
    assert "Traceback" not in result.stderr

    # Verify dedup count was NOT incremented (state table empty or no row).
    import sqlite3
    conn = sqlite3.connect(str(state_db))
    rows = conn.execute("SELECT COUNT(*) FROM scan_state").fetchone()
    conn.close()
    assert rows[0] == 0, "failed send must not burn dedup counter"


def test_scan_handles_multi_backtick_notes_with_dynamic_fencing(tmp_vault, mock_cli_socket):
    """Note containing ``` should be wrapped in a longer fence."""
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text(
        "- [ ] @Nando fix the snippet\n"
        "\n"
        "```python\n"
        "print('hello')\n"
        "```\n"
    )
    state_db = tmp_vault / "state.db"

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(mock_cli_socket.path),
         "--state-db", str(state_db)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr

    import json
    msgs = mock_cli_socket.wait_for(1, timeout=2.0)
    payload = json.loads(msgs[0])
    # The outer fence must be at least 4 backticks (longest run in note is 3).
    assert "````" in payload["text"], "outer fence must be longer than inner ```"
