"""Tests for scripts/archive-daily-notes.py."""
from __future__ import annotations

import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "archive-daily-notes.py"


def _make_note(root: Path, days_ago: int) -> Path:
    d = date.today() - timedelta(days=days_ago)
    p = root / "Daily Notes" / f"{d.isoformat()}.md"
    p.write_text(f"# {d.isoformat()}\n\nsome content\n")
    return p


def _run(vault: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--vault", str(vault)],
        capture_output=True,
        text=True,
        timeout=10,
    )


def test_moves_notes_older_than_10_days(tmp_vault: Path) -> None:
    old = _make_note(tmp_vault, days_ago=15)
    recent = _make_note(tmp_vault, days_ago=5)

    result = _run(tmp_vault)

    assert result.returncode == 0, result.stderr
    assert not old.exists()
    assert (tmp_vault / "Daily Notes" / "Archive" / old.name).exists()
    assert recent.exists()  # untouched


def test_boundary_exactly_10_days_kept(tmp_vault: Path) -> None:
    edge = _make_note(tmp_vault, days_ago=10)
    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr
    # Spec says "older than 10 days" — exactly 10 stays.
    assert edge.exists()


def test_boundary_11_days_archived(tmp_vault: Path) -> None:
    over = _make_note(tmp_vault, days_ago=11)
    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr
    assert not over.exists()
    assert (tmp_vault / "Daily Notes" / "Archive" / over.name).exists()


def test_skips_non_date_filenames(tmp_vault: Path) -> None:
    misc = tmp_vault / "Daily Notes" / "notes-on-foo.md"
    misc.write_text("ad-hoc file")
    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr
    assert misc.exists()  # not archived, name doesn't parse as date


def test_skips_archive_subfolder(tmp_vault: Path) -> None:
    archived = tmp_vault / "Daily Notes" / "Archive" / "2020-01-01.md"
    archived.write_text("already archived")
    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr
    assert archived.exists()
    # Should not move it again or nest it.
    assert not (tmp_vault / "Daily Notes" / "Archive" / "Archive").exists()


def test_does_not_overwrite_existing_archive_entry(tmp_vault: Path) -> None:
    """If the Archive already contains a same-named file, the source stays."""
    # Create an old note and a same-named pre-existing archive entry.
    old = _make_note(tmp_vault, days_ago=15)
    pre_archived = tmp_vault / "Daily Notes" / "Archive" / old.name
    pre_archived.write_text("pre-existing archive content")

    result = _run(tmp_vault)
    assert result.returncode == 0, result.stderr

    # Source must remain (not overwritten, not moved onto the pre-existing file).
    assert old.exists()
    # Pre-existing archive file untouched.
    assert pre_archived.read_text() == "pre-existing archive content"
