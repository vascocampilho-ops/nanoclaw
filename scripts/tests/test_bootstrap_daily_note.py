"""Tests for scripts/bootstrap-daily-note.py."""
from __future__ import annotations

import subprocess
import sys
from datetime import date
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "bootstrap-daily-note.py"


def _run(vault: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--vault", str(vault)],
        capture_output=True,
        text=True,
        timeout=10,
    )


def test_creates_today_note_from_template(tmp_vault: Path) -> None:
    (tmp_vault / "Templates" / "Daily Note.md").write_text(
        "# {{date}}\n\n## Tasks\n\n## Notes\n"
    )

    result = _run(tmp_vault)

    assert result.returncode == 0, result.stderr
    today = date.today().isoformat()
    note = tmp_vault / "Daily Notes" / f"{today}.md"
    assert note.exists()
    content = note.read_text()
    assert today in content
    assert "{{date}}" not in content
    assert "## Tasks" in content


def test_creates_fallback_skeleton_when_template_missing(tmp_vault: Path) -> None:
    (tmp_vault / "Templates" / "Daily Note.md").unlink(missing_ok=True)

    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr

    today = date.today().isoformat()
    note = tmp_vault / "Daily Notes" / f"{today}.md"
    assert note.exists()
    assert today in note.read_text()


def test_idempotent_when_note_already_exists(tmp_vault: Path) -> None:
    today = date.today().isoformat()
    existing = tmp_vault / "Daily Notes" / f"{today}.md"
    existing.write_text("user-written content")

    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr
    # Should not overwrite
    assert existing.read_text() == "user-written content"
