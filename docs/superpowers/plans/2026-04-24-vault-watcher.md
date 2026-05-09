# Vault Watcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the v1 vault-watcher as cron-driven Python scripts that inject messages into a single Sonnet vault agent via the existing CLI socket.

**Architecture:** Five Python scripts (archive, bootstrap, scan, nightly, weekly) plus a one-time TypeScript wiring script. No long-running service. Cron triggers each script; each script talks to `data/cli.sock` via the already-ported `scripts/lib/send_cli_message.py` helper. The vault agent (`ag-dd6c3e869f79`, Sonnet) does all intelligence including rewriting processed source lines.

**Tech Stack:** Python 3.11, pytest, SQLite (stdlib `sqlite3`), TypeScript (for the one-time DB wiring script run via `tsx`), existing `send_cli_message.py` helper.

**Spec:** `docs/superpowers/specs/2026-04-24-vault-watcher-design.md`

---

## File Structure

**New files:**
```
scripts/
  archive-daily-notes.py              # daily archive of old Daily Notes
  bootstrap-daily-note.py             # create today's Daily Note from template
  vault-scan.py                       # scan for @Nando / /plan / /perspectives
  vault-nightly.py                    # 03:15 nightly trigger
  vault-weekly.py                     # Sunday weekly roll-up trigger
  wire-vault-cron.ts                  # one-time DB wiring
  run-archive-daily-notes.sh          # cron wrappers
  run-bootstrap-daily-note.sh
  run-vault-scan.sh
  run-vault-nightly.sh
  run-vault-weekly.sh
  lib/
    vault_scan_state.py               # SQLite dedup state helper
  tests/
    conftest.py                       # pytest fixtures
    test_archive_daily_notes.py
    test_bootstrap_daily_note.py
    test_vault_scan_state.py
    test_vault_scan.py
    test_vault_nightly.py
    test_vault_weekly.py
```

**Modified files:**
```
groups/telegram_vault/CLAUDE.md        # add trigger-type dispatch section
.gitignore                             # ignore data/vault-scan-state.db
```

**Not checked in (documented only):**
```
crontab entries (installed manually)
```

**Responsibility boundaries:**
- `lib/vault_scan_state.py` — pure SQLite CRUD for dedup state. No file I/O, no network.
- `vault-scan.py` — markdown parsing + walking + dedup decision + send. Uses `vault_scan_state` lib.
- `vault-nightly.py` / `vault-weekly.py` — pure trigger senders. No state.
- `archive-daily-notes.py` / `bootstrap-daily-note.py` — pure filesystem ops. No network.

---

## Task 1: Bootstrap Python test infrastructure

**Files:**
- Create: `scripts/tests/__init__.py` (empty)
- Create: `scripts/tests/conftest.py`
- Create: `scripts/tests/README.md`
- Modify: `.gitignore` (add `scripts/__pycache__/` and `scripts/**/__pycache__/`)

- [ ] **Step 1: Install pytest in a project-local venv**

The repo has no pyproject.toml; Python scripts run directly. Create a dedicated venv so pytest is stable.

Run:
```bash
python3 -m venv .venv-scripts
.venv-scripts/bin/pip install --quiet pytest==8.3.3
```

Expected: no errors, `.venv-scripts/bin/pytest` exists.

- [ ] **Step 2: Add venv + cache to .gitignore**

Check `.gitignore` — add these lines if absent:
```
.venv-scripts/
scripts/__pycache__/
scripts/**/__pycache__/
scripts/tests/.pytest_cache/
```

- [ ] **Step 3: Create `scripts/tests/conftest.py`**

```python
"""Shared pytest fixtures for vault-watcher script tests."""
from __future__ import annotations

import os
import socket
import threading
from pathlib import Path

import pytest


@pytest.fixture
def tmp_vault(tmp_path: Path) -> Path:
    """A fresh vault tree with Daily Notes/, Projects/, Templates/, Archive/."""
    (tmp_path / "Daily Notes").mkdir()
    (tmp_path / "Daily Notes" / "Archive").mkdir()
    (tmp_path / "Projects").mkdir()
    (tmp_path / "Templates").mkdir()
    (tmp_path / "Nando").mkdir()
    return tmp_path


@pytest.fixture
def mock_cli_socket(tmp_path: Path):
    """A Unix socket that records every JSON line it receives.

    Yields (socket_path: Path, received: list[str]).
    The socket auto-closes on fixture teardown.
    """
    sock_path = tmp_path / "cli.sock"
    received: list[str] = []
    stop = threading.Event()

    def _serve() -> None:
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(str(sock_path))
        srv.listen(5)
        srv.settimeout(0.2)
        while not stop.is_set():
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                continue
            with conn:
                buf = b""
                while True:
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    buf += chunk
                for line in buf.splitlines():
                    if line.strip():
                        received.append(line.decode("utf-8"))
        srv.close()
        try:
            os.unlink(sock_path)
        except FileNotFoundError:
            pass

    thread = threading.Thread(target=_serve, daemon=True)
    thread.start()
    # Wait for socket file to exist
    for _ in range(50):
        if sock_path.exists():
            break
        threading.Event().wait(0.02)

    yield sock_path, received

    stop.set()
    thread.join(timeout=2)
```

- [ ] **Step 4: Add `scripts/tests/__init__.py`**

Create empty file:
```bash
touch scripts/tests/__init__.py
```

- [ ] **Step 5: Add `scripts/tests/README.md`**

```markdown
# Vault Watcher Tests

Run tests:

    .venv-scripts/bin/pytest scripts/tests/ -v

These cover the vault-watcher cron scripts only. No tests for the `@Nando`
agent prompts themselves — those are exercised in production.
```

- [ ] **Step 6: Sanity check pytest collects nothing yet (no tests exist)**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/ --collect-only
```

Expected: exit 5 ("no tests collected").

- [ ] **Step 7: Commit**

```bash
git add .gitignore scripts/tests/__init__.py scripts/tests/conftest.py scripts/tests/README.md
git commit -m "chore(scripts): bootstrap pytest infra for vault-watcher"
```

---

## Task 2: `archive-daily-notes.py`

**Files:**
- Create: `scripts/tests/test_archive_daily_notes.py`
- Create: `scripts/archive-daily-notes.py`

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/test_archive_daily_notes.py`:

```python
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
    _run(tmp_vault)
    # Spec says "older than 10 days" — exactly 10 stays.
    assert edge.exists()


def test_boundary_11_days_archived(tmp_vault: Path) -> None:
    over = _make_note(tmp_vault, days_ago=11)
    _run(tmp_vault)
    assert not over.exists()
    assert (tmp_vault / "Daily Notes" / "Archive" / over.name).exists()


def test_skips_non_date_filenames(tmp_vault: Path) -> None:
    misc = tmp_vault / "Daily Notes" / "notes-on-foo.md"
    misc.write_text("ad-hoc file")
    _run(tmp_vault)
    assert misc.exists()  # not archived, name doesn't parse as date


def test_skips_archive_subfolder(tmp_vault: Path) -> None:
    archived = tmp_vault / "Daily Notes" / "Archive" / "2020-01-01.md"
    archived.write_text("already archived")
    _run(tmp_vault)
    assert archived.exists()
    # Should not move it again or nest it.
    assert not (tmp_vault / "Daily Notes" / "Archive" / "Archive").exists()
```

- [ ] **Step 2: Run test to verify it fails**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_archive_daily_notes.py -v
```

Expected: all tests FAIL (script doesn't exist).

- [ ] **Step 3: Implement `scripts/archive-daily-notes.py`**

```python
#!/usr/bin/env python3
"""Archive Daily Notes older than 10 days.

Moves files matching `YYYY-MM-DD.md` from `<vault>/Daily Notes/` to
`<vault>/Daily Notes/Archive/`. Skips anything already in Archive/ and
anything whose filename isn't a valid date.

Mirrors v1 vault-watcher's `archiveOldDailyNotes()`.
"""
from __future__ import annotations

import argparse
import logging
import re
import shutil
import sys
from datetime import date, timedelta
from pathlib import Path

ARCHIVE_AFTER_DAYS = 10
DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})\.md$")

log = logging.getLogger("archive-daily-notes")


def parse_date(filename: str) -> date | None:
    m = DATE_RE.match(filename)
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def archive(vault_root: Path) -> int:
    daily = vault_root / "Daily Notes"
    archive_dir = daily / "Archive"
    archive_dir.mkdir(parents=True, exist_ok=True)

    cutoff = date.today() - timedelta(days=ARCHIVE_AFTER_DAYS)
    moved = 0
    for entry in daily.iterdir():
        if entry.is_dir():
            continue  # skip Archive/ and any subfolders
        note_date = parse_date(entry.name)
        if note_date is None:
            continue
        if note_date >= cutoff:
            continue
        target = archive_dir / entry.name
        shutil.move(str(entry), str(target))
        log.info("archived %s", entry.name)
        moved += 1
    return moved


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--vault",
        default=str(Path.home() / "vault"),
        help="Path to the Obsidian vault root (default: ~/vault)",
    )
    args = parser.parse_args()

    logging.basicConfig(
        format="%(levelname)s %(name)s: %(message)s",
        level=logging.INFO,
        stream=sys.stderr,
    )

    vault = Path(args.vault)
    if not (vault / "Daily Notes").is_dir():
        log.error("Daily Notes directory not found under %s", vault)
        return 1

    moved = archive(vault)
    log.info("archive run complete: %d files moved", moved)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

Make executable:
```bash
chmod +x scripts/archive-daily-notes.py
```

- [ ] **Step 4: Run test to verify all pass**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_archive_daily_notes.py -v
```

Expected: 5 PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/archive-daily-notes.py scripts/tests/test_archive_daily_notes.py
git commit -m "feat(vault): archive-daily-notes.py — move 10+ day-old notes to Archive/"
```

---

## Task 3: `bootstrap-daily-note.py`

**Files:**
- Create: `scripts/tests/test_bootstrap_daily_note.py`
- Create: `scripts/bootstrap-daily-note.py`

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/test_bootstrap_daily_note.py`:

```python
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
    assert result.returncode == 0

    today = date.today().isoformat()
    note = tmp_vault / "Daily Notes" / f"{today}.md"
    assert note.exists()
    assert today in note.read_text()


def test_idempotent_when_note_already_exists(tmp_vault: Path) -> None:
    today = date.today().isoformat()
    existing = tmp_vault / "Daily Notes" / f"{today}.md"
    existing.write_text("user-written content")

    result = _run(tmp_vault)
    assert result.returncode == 0
    # Should not overwrite
    assert existing.read_text() == "user-written content"
```

- [ ] **Step 2: Run test to verify it fails**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_bootstrap_daily_note.py -v
```

Expected: 3 FAIL.

- [ ] **Step 3: Implement `scripts/bootstrap-daily-note.py`**

```python
#!/usr/bin/env python3
"""Ensure today's Daily Note exists.

If `<vault>/Daily Notes/YYYY-MM-DD.md` is missing for today, create it from
`<vault>/Templates/Daily Note.md` (with `{{date}}` substituted), or from a
built-in skeleton if the template is absent.

Uses `O_CREAT | O_EXCL` to avoid races with concurrent bootstrap runs.

Mirrors v1 vault-watcher's `ensureDailyNoteExists()`.
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import date
from pathlib import Path

FALLBACK_TEMPLATE = "# {{date}}\n\n## Tasks\n\n## Notes\n"

log = logging.getLogger("bootstrap-daily-note")


def render(template_body: str, today: str) -> str:
    return template_body.replace("{{date}}", today)


def bootstrap(vault_root: Path) -> bool:
    today = date.today().isoformat()
    note = vault_root / "Daily Notes" / f"{today}.md"

    template = vault_root / "Templates" / "Daily Note.md"
    if template.is_file():
        body = render(template.read_text(), today)
    else:
        body = render(FALLBACK_TEMPLATE, today)

    note.parent.mkdir(parents=True, exist_ok=True)

    try:
        fd = os.open(note, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    except FileExistsError:
        log.info("daily note already exists: %s", note.name)
        return False

    with os.fdopen(fd, "w") as fp:
        fp.write(body)
    log.info("created daily note: %s", note.name)
    return True


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--vault",
        default=str(Path.home() / "vault"),
        help="Path to the Obsidian vault root (default: ~/vault)",
    )
    args = parser.parse_args()

    logging.basicConfig(
        format="%(levelname)s %(name)s: %(message)s",
        level=logging.INFO,
        stream=sys.stderr,
    )

    vault = Path(args.vault)
    if not vault.is_dir():
        log.error("vault not found: %s", vault)
        return 1

    bootstrap(vault)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

Make executable:
```bash
chmod +x scripts/bootstrap-daily-note.py
```

- [ ] **Step 4: Run tests to verify pass**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_bootstrap_daily_note.py -v
```

Expected: 3 PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/bootstrap-daily-note.py scripts/tests/test_bootstrap_daily_note.py
git commit -m "feat(vault): bootstrap-daily-note.py — create today's note from template"
```

---

## Task 4: Shared dedup state library `scripts/lib/vault_scan_state.py`

**Files:**
- Create: `scripts/tests/test_vault_scan_state.py`
- Create: `scripts/lib/vault_scan_state.py`

- [ ] **Step 1: Write the failing test**

Create `scripts/tests/test_vault_scan_state.py`:

```python
"""Tests for scripts/lib/vault_scan_state.py."""
from __future__ import annotations

import importlib.util
import time
from pathlib import Path

SPEC_PATH = (
    Path(__file__).resolve().parent.parent / "lib" / "vault_scan_state.py"
)


def _load_module():
    spec = importlib.util.spec_from_file_location("vault_scan_state", SPEC_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_submit_new_line_returns_true(tmp_path: Path) -> None:
    mod = _load_module()
    state = mod.ScanState(tmp_path / "state.db")

    assert state.should_submit("notes/foo.md", "abcd1234") is True
    state.record_submit("notes/foo.md", "abcd1234")


def test_submit_returns_false_after_three_submits(tmp_path: Path) -> None:
    mod = _load_module()
    state = mod.ScanState(tmp_path / "state.db")

    for _ in range(3):
        assert state.should_submit("notes/foo.md", "abcd1234") is True
        state.record_submit("notes/foo.md", "abcd1234")

    assert state.should_submit("notes/foo.md", "abcd1234") is False


def test_clear_on_writeback(tmp_path: Path) -> None:
    mod = _load_module()
    state = mod.ScanState(tmp_path / "state.db")

    state.record_submit("notes/foo.md", "abcd1234")
    state.record_submit("notes/foo.md", "abcd1234")
    state.clear("notes/foo.md", "abcd1234")
    assert state.should_submit("notes/foo.md", "abcd1234") is True


def test_different_lines_tracked_independently(tmp_path: Path) -> None:
    mod = _load_module()
    state = mod.ScanState(tmp_path / "state.db")

    for _ in range(3):
        state.record_submit("notes/foo.md", "abcd1234")

    # Different line_hash — still submittable.
    assert state.should_submit("notes/foo.md", "efef5678") is True


def test_older_than_24h_entries_do_not_block(tmp_path: Path) -> None:
    mod = _load_module()
    state = mod.ScanState(tmp_path / "state.db", now_fn=lambda: 1000.0)

    for _ in range(3):
        state.record_submit("notes/foo.md", "abcd1234")
    assert state.should_submit("notes/foo.md", "abcd1234") is False

    # Advance clock past 24h
    state.now_fn = lambda: 1000.0 + 25 * 3600
    assert state.should_submit("notes/foo.md", "abcd1234") is True
```

- [ ] **Step 2: Run to verify fail**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_vault_scan_state.py -v
```

Expected: 5 FAIL.

- [ ] **Step 3: Create the lib directory and `__init__.py`**

```bash
mkdir -p scripts/lib
touch scripts/lib/__init__.py
```

Note: `scripts/lib/send_cli_message.py` already exists in this directory.

- [ ] **Step 4: Implement `scripts/lib/vault_scan_state.py`**

```python
"""Dedup state for vault-scan.py.

A single SQLite table tracks submit history per `(file_path, line_hash)`.
Used to prevent infinite resubmission when the agent fails to write back
the "→ [[...]]" marker on the source line.

Policy: 3 submits inside a 24h window blocks further submits until either
(a) the oldest entry falls outside 24h, or (b) someone calls clear()
(done by the scanner when it detects the writeback marker on the line).
"""
from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Callable


SCHEMA = """
CREATE TABLE IF NOT EXISTS scan_state (
    file_path       TEXT NOT NULL,
    line_hash       TEXT NOT NULL,
    submit_count    INTEGER NOT NULL DEFAULT 0,
    first_submit_ts REAL NOT NULL,
    last_submit_ts  REAL NOT NULL,
    PRIMARY KEY (file_path, line_hash)
);
"""

BLOCK_AFTER = 3
BLOCK_WINDOW_SECONDS = 24 * 3600


class ScanState:
    def __init__(
        self,
        db_path: Path,
        now_fn: Callable[[], float] = time.time,
    ) -> None:
        self.db_path = db_path
        self.now_fn = now_fn
        self._conn = sqlite3.connect(str(db_path))
        self._conn.executescript(SCHEMA)
        self._conn.commit()

    def should_submit(self, file_path: str, line_hash: str) -> bool:
        row = self._conn.execute(
            "SELECT submit_count, first_submit_ts FROM scan_state "
            "WHERE file_path = ? AND line_hash = ?",
            (file_path, line_hash),
        ).fetchone()
        if row is None:
            return True
        count, first_ts = row
        if count < BLOCK_AFTER:
            return True
        if self.now_fn() - first_ts > BLOCK_WINDOW_SECONDS:
            return True
        return False

    def record_submit(self, file_path: str, line_hash: str) -> None:
        now = self.now_fn()
        self._conn.execute(
            """
            INSERT INTO scan_state (file_path, line_hash, submit_count,
                                    first_submit_ts, last_submit_ts)
            VALUES (?, ?, 1, ?, ?)
            ON CONFLICT(file_path, line_hash) DO UPDATE SET
                submit_count = submit_count + 1,
                last_submit_ts = excluded.last_submit_ts
            """,
            (file_path, line_hash, now, now),
        )
        self._conn.commit()

    def clear(self, file_path: str, line_hash: str) -> None:
        self._conn.execute(
            "DELETE FROM scan_state WHERE file_path = ? AND line_hash = ?",
            (file_path, line_hash),
        )
        self._conn.commit()
```

- [ ] **Step 5: Run tests to verify pass**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_vault_scan_state.py -v
```

Expected: 5 PASS.

- [ ] **Step 6: Commit**

```bash
git add scripts/lib/__init__.py scripts/lib/vault_scan_state.py scripts/tests/test_vault_scan_state.py
git commit -m "feat(vault): vault_scan_state dedup helper (SQLite)"
```

---

## Task 5: `vault-scan.py` — parser + submit loop

**Files:**
- Create: `scripts/tests/test_vault_scan.py`
- Create: `scripts/vault-scan.py`

- [ ] **Step 1: Write the failing parser test**

Create `scripts/tests/test_vault_scan.py`:

```python
"""Tests for scripts/vault-scan.py — parser + scan + send loop."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "vault-scan.py"


def _load_script():
    """Load the script as a module for in-process unit testing of parser."""
    spec = importlib.util.spec_from_file_location("vault_scan", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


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


# --- End-to-end subprocess tests ---------------------------------------

def test_scan_sends_message_for_new_nando_line(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando draft follow-up\n")

    result = subprocess.run(
        [
            sys.executable, str(SCRIPT),
            "--vault", str(tmp_vault),
            "--socket", str(sock_path),
            "--state-db", str(tmp_vault / "state.db"),
        ],
        capture_output=True, text=True, timeout=10,
    )

    assert result.returncode == 0, result.stderr
    assert len(received) == 1
    payload = json.loads(received[0])
    assert payload["to"]["channelType"] == "cli"
    assert payload["to"]["platformId"] == "vault-cron"
    assert "## ASSIGNMENT" in payload["text"]
    assert "draft follow-up" in payload["text"]


def test_scan_skips_already_processed_lines(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text(
        "- [x] @Nando old job → [[Nando/2026-04-20-old-job]]\n"
        "- [ ] @Nando new job\n"
    )

    subprocess.run(
        [
            sys.executable, str(SCRIPT),
            "--vault", str(tmp_vault),
            "--socket", str(sock_path),
            "--state-db", str(tmp_vault / "state.db"),
        ],
        capture_output=True, text=True, timeout=10, check=True,
    )

    assert len(received) == 1
    assert "new job" in json.loads(received[0])["text"]


def test_scan_skips_archive_subfolder(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    archived = tmp_vault / "Daily Notes" / "Archive" / "2020-01-01.md"
    archived.write_text("- [ ] @Nando ancient job\n")

    subprocess.run(
        [
            sys.executable, str(SCRIPT),
            "--vault", str(tmp_vault),
            "--socket", str(sock_path),
            "--state-db", str(tmp_vault / "state.db"),
        ],
        capture_output=True, text=True, timeout=10, check=True,
    )

    assert received == []  # Archive/ is skipped


def test_scan_walks_projects_directory(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    proj = tmp_vault / "Projects" / "RAMP.md"
    proj.write_text("## Tasks\n- [ ] @Nando write exec summary\n")

    subprocess.run(
        [
            sys.executable, str(SCRIPT),
            "--vault", str(tmp_vault),
            "--socket", str(sock_path),
            "--state-db", str(tmp_vault / "state.db"),
        ],
        capture_output=True, text=True, timeout=10, check=True,
    )

    assert len(received) == 1
    assert "exec summary" in json.loads(received[0])["text"]


def test_scan_dedupes_across_runs(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando ongoing job\n")

    common = [
        sys.executable, str(SCRIPT),
        "--vault", str(tmp_vault),
        "--socket", str(sock_path),
        "--state-db", str(tmp_vault / "state.db"),
    ]
    # 3 submits allowed
    for _ in range(3):
        subprocess.run(common, capture_output=True, text=True, timeout=10, check=True)
    assert len(received) == 3

    # 4th submit blocked by dedup
    subprocess.run(common, capture_output=True, text=True, timeout=10, check=True)
    assert len(received) == 3


def test_scan_clears_dedup_when_line_has_writeback_marker(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    daily = tmp_vault / "Daily Notes" / "2026-04-24.md"
    daily.write_text("- [ ] @Nando foo\n")

    common = [
        sys.executable, str(SCRIPT),
        "--vault", str(tmp_vault),
        "--socket", str(sock_path),
        "--state-db", str(tmp_vault / "state.db"),
    ]
    subprocess.run(common, capture_output=True, text=True, timeout=10, check=True)
    assert len(received) == 1

    # Simulate agent writeback.
    daily.write_text("- [x] @Nando foo → [[Nando/2026-04-24-foo]]\n")
    subprocess.run(common, capture_output=True, text=True, timeout=10, check=True)
    # No new submit — line is processed.
    assert len(received) == 1
```

- [ ] **Step 2: Run to verify fail**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_vault_scan.py -v
```

Expected: all fail (script doesn't exist).

- [ ] **Step 3: Implement `scripts/vault-scan.py`**

```python
#!/usr/bin/env python3
"""Scan Daily Notes + Projects for @Nando/@plan/@perspectives jobs.

For each unprocessed job line, submit a CLI-socket message to the vault
agent (via messaging_group cli/vault-cron). Uses scripts/lib/vault_scan_state
for dedup; agent is expected to rewrite the source line with a
"→ [[Nando/YYYY-MM-DD-<slug>]]" marker after completing the work.

Mirrors v1 vault-watcher's processVaultTasks() and processCommandJobs().
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import logging
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Iterator

HERE = Path(__file__).resolve().parent
LIB = HERE / "lib"

# Load sibling libs without importing a package.
def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

vault_scan_state = _load("vault_scan_state", LIB / "vault_scan_state.py")
send_cli_message = _load("send_cli_message", LIB / "send_cli_message.py")

log = logging.getLogger("vault-scan")

# Must match agent's writeback marker. Any line containing `→ [[` is done.
PROCESSED_MARKER = "→ [["

# Matches "@Nando ..." (optionally in a checkbox), "/plan ...", "/perspectives ..."
ASSIGN_RE = re.compile(r"^(?:\s*-\s*\[[ xX]\]\s*)?@Nando\b\s*:?\s*(.+)$")
PLAN_RE = re.compile(r"^\s*/plan\s+(.+)$")
PERSPECTIVES_RE = re.compile(r"^\s*/perspectives\s+(.+)$")


@dataclass
class Job:
    kind: str  # 'assignment' | 'plan' | 'perspectives'
    file_path: Path
    line_number: int  # 1-based
    original_line: str
    instruction: str

    @property
    def line_hash(self) -> str:
        return hashlib.sha256(self.original_line.encode("utf-8")).hexdigest()[:8]


def find_jobs_in_text(text: str, file_path: Path | None = None) -> Iterator[Job]:
    """Parse a markdown string, yielding one Job per job line.

    `file_path` is carried through so a subprocess test can use this directly.
    When None, it's set to Path('<text>') for unit tests.
    """
    fp = file_path or Path("<text>")
    for idx, raw_line in enumerate(text.splitlines(), start=1):
        line = raw_line.rstrip("\n")
        if PROCESSED_MARKER in line:
            continue
        m = ASSIGN_RE.match(line)
        if m:
            yield Job("assignment", fp, idx, line, m.group(1).strip())
            continue
        m = PLAN_RE.match(line)
        if m:
            yield Job("plan", fp, idx, line, m.group(1).strip())
            continue
        m = PERSPECTIVES_RE.match(line)
        if m:
            yield Job("perspectives", fp, idx, line, m.group(1).strip())


def _scan_dirs(vault: Path) -> list[Path]:
    dirs = []
    daily = vault / "Daily Notes"
    if daily.is_dir():
        dirs.append(daily)
    projects = vault / "Projects"
    if projects.is_dir():
        dirs.append(projects)
    return dirs


def iter_source_files(vault: Path) -> Iterator[Path]:
    for root in _scan_dirs(vault):
        for p in root.rglob("*.md"):
            # Skip anything inside any 'Archive' subfolder.
            if "Archive" in p.parts:
                continue
            yield p


def build_prompt(job: Job, vault: Path) -> str:
    rel = job.file_path.relative_to(vault)
    full_note = job.file_path.read_text()
    header = {
        "assignment": "## ASSIGNMENT",
        "plan": "## PLAN",
        "perspectives": "## PERSPECTIVES",
    }[job.kind]
    output_hint = {
        "assignment": (
            "Write your output to vault/Nando/YYYY-MM-DD-<slug>.md. "
            "Then edit the source line in `{rel}` from the 'line:' above to "
            "'- [x] @Nando ... → [[Nando/YYYY-MM-DD-<slug>]]'."
        ),
        "plan": (
            "Write your plan to vault/Plans/YYYY-MM-DD-<slug>.md. "
            "Rewrite the source line to include '→ [[Plans/YYYY-MM-DD-<slug>]]'."
        ),
        "perspectives": (
            "Write the perspectives doc to vault/Perspectives/YYYY-MM-DD-<slug>.md. "
            "Rewrite the source line to include '→ [[Perspectives/YYYY-MM-DD-<slug>]]'."
        ),
    }[job.kind].format(rel=rel)

    return (
        f"{header}\n"
        f"source: {rel}\n"
        f"line: {job.original_line}\n"
        f"line_hash: {job.line_hash}\n\n"
        f"full_note:\n"
        f"```\n{full_note}\n```\n\n"
        f"{output_hint}"
    )


def run(
    vault: Path,
    socket_path: Path,
    state_db: Path,
) -> int:
    state = vault_scan_state.ScanState(state_db)
    submitted = 0
    for fp in iter_source_files(vault):
        text = fp.read_text()
        for job in find_jobs_in_text(text, file_path=fp):
            key = str(job.file_path.relative_to(vault))
            # If line has been processed elsewhere (marker present anywhere),
            # the find_jobs_in_text already skipped it. Drop stale state.
            state.clear(key, job.line_hash)

            if not state.should_submit(key, job.line_hash):
                log.warning(
                    "skipping (3+ submits in 24h): %s:%d %s",
                    key, job.line_number, job.original_line[:60],
                )
                continue

            prompt = build_prompt(job, vault)
            thread_id = f"{job.kind}-{fp.stem}-{job.line_hash}"
            send_cli_message.send(
                channel_type="cli",
                platform_id="vault-cron",
                text=prompt,
                thread_id=thread_id,
                socket_path=socket_path,
            )
            state.record_submit(key, job.line_hash)
            submitted += 1
            log.info("submitted %s job %s:%d", job.kind, key, job.line_number)

    log.info("scan complete: %d jobs submitted", submitted)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--vault", default=str(Path.home() / "vault"),
        help="Obsidian vault root",
    )
    parser.add_argument(
        "--socket",
        default=str(Path(__file__).resolve().parent.parent / "data" / "cli.sock"),
        help="Path to CLI socket",
    )
    parser.add_argument(
        "--state-db",
        default=str(Path(__file__).resolve().parent.parent / "data" / "vault-scan-state.db"),
        help="Path to dedup SQLite DB",
    )
    args = parser.parse_args()

    logging.basicConfig(
        format="%(levelname)s %(name)s: %(message)s",
        level=logging.INFO,
        stream=sys.stderr,
    )

    return run(Path(args.vault), Path(args.socket), Path(args.state_db))


if __name__ == "__main__":
    sys.exit(main())
```

Make executable:
```bash
chmod +x scripts/vault-scan.py
```

- [ ] **Step 4: Run all vault-scan tests to verify pass**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_vault_scan.py -v
```

Expected: 12 PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/vault-scan.py scripts/tests/test_vault_scan.py
git commit -m "feat(vault): vault-scan.py — @Nando/plan/perspectives scanner with dedup"
```

---

## Task 6: `vault-nightly.py` and `vault-weekly.py`

**Files:**
- Create: `scripts/tests/test_vault_nightly.py`
- Create: `scripts/tests/test_vault_weekly.py`
- Create: `scripts/vault-nightly.py`
- Create: `scripts/vault-weekly.py`

- [ ] **Step 1: Write the failing tests**

Create `scripts/tests/test_vault_nightly.py`:

```python
"""Tests for scripts/vault-nightly.py."""
from __future__ import annotations

import json
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "vault-nightly.py"


def test_nightly_sends_prompt_for_yesterday(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    (tmp_vault / "Daily Notes" / f"{yesterday}.md").write_text(
        f"# {yesterday}\n- note\n"
    )

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(sock_path)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert len(received) == 1
    payload = json.loads(received[0])
    assert payload["to"]["channelType"] == "cli"
    assert payload["to"]["platformId"] == "vault-cron"
    assert payload["to"]["threadId"] == f"nightly-{yesterday}"
    assert "## NIGHTLY" in payload["text"]
    assert yesterday in payload["text"]


def test_nightly_exits_zero_when_yesterday_missing(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(sock_path)],
        capture_output=True, text=True, timeout=10,
    )
    # No crash — just a logged skip.
    assert result.returncode == 0
    assert received == []
```

Create `scripts/tests/test_vault_weekly.py`:

```python
"""Tests for scripts/vault-weekly.py."""
from __future__ import annotations

import json
import subprocess
import sys
from datetime import date, timedelta
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "vault-weekly.py"


def test_weekly_sends_roll_up_prompt(tmp_vault, mock_cli_socket):
    sock_path, received = mock_cli_socket
    # Populate last 7 days of daily notes.
    for n in range(1, 8):
        d = (date.today() - timedelta(days=n)).isoformat()
        (tmp_vault / "Daily Notes" / f"{d}.md").write_text(f"# {d}\n")

    result = subprocess.run(
        [sys.executable, str(SCRIPT),
         "--vault", str(tmp_vault),
         "--socket", str(sock_path)],
        capture_output=True, text=True, timeout=10,
    )
    assert result.returncode == 0, result.stderr
    assert len(received) == 1
    payload = json.loads(received[0])
    assert "## WEEKLY" in payload["text"]
    assert payload["to"]["threadId"].startswith("weekly-")
```

- [ ] **Step 2: Run to verify fail**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_vault_nightly.py scripts/tests/test_vault_weekly.py -v
```

Expected: 3 FAIL.

- [ ] **Step 3: Implement `scripts/vault-nightly.py`**

```python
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
import sys
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


send_cli_message = _load("send_cli_message", HERE / "lib" / "send_cli_message.py")

log = logging.getLogger("vault-nightly")


def run(vault: Path, socket_path: Path) -> int:
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    note = vault / "Daily Notes" / f"{yesterday}.md"

    if not note.is_file():
        log.info("no daily note for %s — skipping nightly", yesterday)
        return 0

    note_text = note.read_text()
    prompt = (
        f"## NIGHTLY\n"
        f"date: {yesterday}\n"
        f"daily_note: Daily Notes/{yesterday}.md\n\n"
        f"full_note:\n"
        f"```\n{note_text}\n```\n\n"
        f"Run the nightly pipeline for this note: extract meetings, decisions, "
        f"outcomes, sessions, and update the preference ledger. See your "
        f"CLAUDE.md for the full processor instructions."
    )

    send_cli_message.send(
        channel_type="cli",
        platform_id="vault-cron",
        text=prompt,
        thread_id=f"nightly-{yesterday}",
        socket_path=socket_path,
    )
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
```

- [ ] **Step 4: Implement `scripts/vault-weekly.py`**

```python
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
import sys
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


send_cli_message = _load("send_cli_message", HERE / "lib" / "send_cli_message.py")

log = logging.getLogger("vault-weekly")


def run(vault: Path, socket_path: Path) -> int:
    today = date.today()
    start = (today - timedelta(days=7)).isoformat()
    end = today.isoformat()

    daily_refs: list[str] = []
    for n in range(1, 8):
        d = (today - timedelta(days=n)).isoformat()
        if (vault / "Daily Notes" / f"{d}.md").is_file():
            daily_refs.append(f"- Daily Notes/{d}.md")

    prompt = (
        f"## WEEKLY\n"
        f"week_start: {start}\n"
        f"week_end: {end}\n\n"
        f"covered_notes:\n"
        + "\n".join(daily_refs)
        + "\n\n"
        f"Produce the weekly intelligence roll-up across the above daily "
        f"notes. See your CLAUDE.md for roll-up format + destination."
    )

    send_cli_message.send(
        channel_type="cli",
        platform_id="vault-cron",
        text=prompt,
        thread_id=f"weekly-{end}",
        socket_path=socket_path,
    )
    log.info("weekly trigger sent for week ending %s", end)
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
```

Make executable:
```bash
chmod +x scripts/vault-nightly.py scripts/vault-weekly.py
```

- [ ] **Step 5: Run tests to verify pass**

Run:
```bash
.venv-scripts/bin/pytest scripts/tests/test_vault_nightly.py scripts/tests/test_vault_weekly.py -v
```

Expected: 3 PASS.

- [ ] **Step 6: Commit**

```bash
git add scripts/vault-nightly.py scripts/vault-weekly.py scripts/tests/test_vault_nightly.py scripts/tests/test_vault_weekly.py
git commit -m "feat(vault): nightly + weekly triggers"
```

---

## Task 7: Shell cron wrappers

**Files:**
- Create: `scripts/run-archive-daily-notes.sh`
- Create: `scripts/run-bootstrap-daily-note.sh`
- Create: `scripts/run-vault-scan.sh`
- Create: `scripts/run-vault-nightly.sh`
- Create: `scripts/run-vault-weekly.sh`

- [ ] **Step 1: Create the five wrappers**

All five follow the same pattern (the one for `archive-daily-notes` shown; the other four are identical except for the script invoked and its args).

`scripts/run-archive-daily-notes.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/archive-daily-notes.py \
    --vault "$HOME/vault" \
    2>&1
```

`scripts/run-bootstrap-daily-note.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/bootstrap-daily-note.py \
    --vault "$HOME/vault" \
    2>&1
```

`scripts/run-vault-scan.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/vault-scan.py \
    --vault "$HOME/vault" \
    --socket "$(pwd)/data/cli.sock" \
    --state-db "$(pwd)/data/vault-scan-state.db" \
    2>&1
```

`scripts/run-vault-nightly.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/vault-nightly.py \
    --vault "$HOME/vault" \
    --socket "$(pwd)/data/cli.sock" \
    2>&1
```

`scripts/run-vault-weekly.sh`:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/vault-weekly.py \
    --vault "$HOME/vault" \
    --socket "$(pwd)/data/cli.sock" \
    2>&1
```

- [ ] **Step 2: Make all executable**

```bash
chmod +x scripts/run-archive-daily-notes.sh \
         scripts/run-bootstrap-daily-note.sh \
         scripts/run-vault-scan.sh \
         scripts/run-vault-nightly.sh \
         scripts/run-vault-weekly.sh
```

- [ ] **Step 3: Smoke test each wrapper**

The CLI socket is live in production (`data/cli.sock`), so these will actually send messages. Before production wiring (Task 8 creates the destination mg), test bootstrap + archive only — they do pure filesystem ops.

```bash
./scripts/run-bootstrap-daily-note.sh
ls -la "$HOME/vault/Daily Notes/$(date +%F).md"
./scripts/run-archive-daily-notes.sh
```

Expected: today's note present, no errors.

Do NOT run `run-vault-scan.sh` / `run-vault-nightly.sh` / `run-vault-weekly.sh` yet — the messaging group doesn't exist until Task 8 and the cron user isn't authorized yet; the router will drop the inbound event.

- [ ] **Step 4: Commit**

```bash
git add scripts/run-archive-daily-notes.sh scripts/run-bootstrap-daily-note.sh scripts/run-vault-scan.sh scripts/run-vault-nightly.sh scripts/run-vault-weekly.sh
git commit -m "feat(vault): cron wrappers for vault-watcher scripts"
```

---

## Task 8: `wire-vault-cron.ts` — one-time DB wiring

**Files:**
- Create: `scripts/wire-vault-cron.ts`

- [ ] **Step 1: Review existing wiring helpers**

Before writing, read `src/db/agent-groups.ts`, `src/db/messaging-groups.ts`, `src/db/user-roles.ts` (or equivalent) to understand the idiomatic create APIs. Do this via:

```bash
ls src/db/
```

Look for the module that creates messaging_groups and messaging_group_agents. Use the same APIs that other setup scripts use (e.g., `scripts/init-first-agent.ts` is a good reference — it does similar wiring).

- [ ] **Step 2: Create `scripts/wire-vault-cron.ts`**

```typescript
/**
 * One-time vault-cron wiring script.
 *
 * Idempotent — safe to re-run.
 *
 * Creates:
 *  - user cli:vault-cron (kind=bot, display=Vault Cron)
 *  - user_role owner scoped to ag-dd6c3e869f79
 *  - messaging_group cli/vault-cron (is_group=0, unknown_sender_policy=strict)
 *  - messaging_group_agents wiring (engage_mode=pattern, engage_pattern='.',
 *    session_mode=per-thread, priority=0)
 *
 * Deletes (if present):
 *  - agent_group ag-c795846fbaf3 (Vault Assignments, folder=vault)
 *  - agent_group ag-7b1075557b60 (Vault Haiku Extractor, folder=vault_haiku)
 *  - the corresponding groups/vault/ and groups/vault_haiku/ directories
 *
 * Prereq: data/v2.db must already contain ag-dd6c3e869f79.
 *
 * Run:
 *   pnpm exec tsx scripts/wire-vault-cron.ts
 */
import fs from 'fs';
import path from 'path';

import { DATA_DIR } from '../src/config.js';
import { openCentralDb } from '../src/db/connection.js';
import { log } from '../src/log.js';

const VAULT_AGENT_ID = 'ag-dd6c3e869f79';
const DOOMED_AGENT_IDS = ['ag-c795846fbaf3', 'ag-7b1075557b60'];
const DOOMED_FOLDERS = ['vault', 'vault_haiku'];

const CRON_USER_ID = 'cli:vault-cron';
const MG_CHANNEL_TYPE = 'cli';
const MG_PLATFORM_ID = 'vault-cron';

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Math.random().toString(16).slice(2, 14)}`;
}

async function main(): Promise<void> {
  const db = openCentralDb(path.join(DATA_DIR, 'v2.db'));

  // Verify the target agent_group exists.
  const target = db
    .prepare('SELECT id FROM agent_groups WHERE id = ?')
    .get(VAULT_AGENT_ID) as { id: string } | undefined;
  if (!target) {
    throw new Error(
      `vault agent_group ${VAULT_AGENT_ID} not found in data/v2.db`,
    );
  }

  db.exec('BEGIN');
  try {
    // 1. Create cron user (idempotent).
    db.prepare(
      `INSERT INTO users (id, kind, display_name, created_at)
       VALUES (?, 'bot', 'Vault Cron', ?)
       ON CONFLICT(id) DO NOTHING`,
    ).run(CRON_USER_ID, nowIso());

    // 2. Owner role scoped to the vault agent.
    db.prepare(
      `INSERT INTO user_roles (user_id, role, agent_group_id)
       VALUES (?, 'owner', ?)
       ON CONFLICT DO NOTHING`,
    ).run(CRON_USER_ID, VAULT_AGENT_ID);

    // 3. Messaging group.
    const existingMg = db
      .prepare(
        `SELECT id FROM messaging_groups
         WHERE channel_type = ? AND platform_id = ?`,
      )
      .get(MG_CHANNEL_TYPE, MG_PLATFORM_ID) as { id: string } | undefined;

    let mgId: string;
    if (existingMg) {
      mgId = existingMg.id;
      log.info('messaging_group already exists', { mgId });
    } else {
      mgId = makeId('mg');
      db.prepare(
        `INSERT INTO messaging_groups
           (id, channel_type, platform_id, name, is_group,
            unknown_sender_policy, created_at)
         VALUES (?, ?, ?, ?, 0, 'strict', ?)`,
      ).run(mgId, MG_CHANNEL_TYPE, MG_PLATFORM_ID, 'Vault Cron', nowIso());
      log.info('created messaging_group', { mgId });
    }

    // 4. Wiring.
    const existingWiring = db
      .prepare(
        `SELECT id FROM messaging_group_agents
         WHERE messaging_group_id = ? AND agent_group_id = ?`,
      )
      .get(mgId, VAULT_AGENT_ID) as { id: string } | undefined;

    if (!existingWiring) {
      db.prepare(
        `INSERT INTO messaging_group_agents
           (id, messaging_group_id, agent_group_id, session_mode,
            priority, engage_mode, engage_pattern, sender_scope,
            ignored_message_policy, created_at)
         VALUES (?, ?, ?, 'per-thread', 0, 'pattern', '.', NULL, NULL, ?)`,
      ).run(makeId('wire'), mgId, VAULT_AGENT_ID, nowIso());
      log.info('created wiring', { mgId, agentId: VAULT_AGENT_ID });
    } else {
      log.info('wiring already exists', { mgId, agentId: VAULT_AGENT_ID });
    }

    // 5. Delete doomed agent_groups. Defer FK checks so child-row
    //    cleanup order doesn't trip us up.
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const id of DOOMED_AGENT_IDS) {
      const rows: string[] = ['messaging_group_agents', 'user_roles',
                              'agent_group_members', 'sessions',
                              'pending_approvals', 'agent_destinations',
                              'pending_sender_approvals',
                              'pending_channel_approvals'];
      for (const t of rows) {
        db.prepare(`DELETE FROM ${t} WHERE agent_group_id = ?`).run(id);
      }
      const res = db.prepare('DELETE FROM agent_groups WHERE id = ?').run(id);
      if (res.changes > 0) log.info('deleted agent_group', { id });
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // 6. Remove orphan folders (outside DB tx).
  const groupsDir = path.join(
    path.dirname(DATA_DIR),
    'groups',
  );
  for (const folder of DOOMED_FOLDERS) {
    const p = path.join(groupsDir, folder);
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
      log.info('removed orphan folder', { folder });
    }
  }

  log.info('wire-vault-cron complete');
}

void main().catch((err) => {
  console.error('wire-vault-cron failed:', err);
  process.exit(1);
});
```

- [ ] **Step 3: Dry-run verification — backup DB first**

```bash
cp data/v2.db data/v2.db.pre-wire-vault-cron.$(date +%s)
```

Expected: backup file created.

- [ ] **Step 4: Run the wiring**

```bash
pnpm exec tsx scripts/wire-vault-cron.ts
```

Expected: exits 0; log lines show user/mg/wiring created and doomed groups removed.

- [ ] **Step 5: Verify the post-state**

```bash
sqlite3 data/v2.db "SELECT id, name, folder FROM agent_groups WHERE name LIKE '%ault%';"
sqlite3 data/v2.db "SELECT channel_type, platform_id, name FROM messaging_groups WHERE platform_id = 'vault-cron';"
sqlite3 data/v2.db "SELECT mga.agent_group_id, mga.session_mode, mga.engage_mode, mga.engage_pattern FROM messaging_group_agents mga JOIN messaging_groups mg ON mga.messaging_group_id = mg.id WHERE mg.platform_id = 'vault-cron';"
sqlite3 data/v2.db "SELECT user_id, role, agent_group_id FROM user_roles WHERE user_id = 'cli:vault-cron';"
ls groups/ | grep -E '^(vault|vault_haiku)$' || echo 'orphan folders gone'
```

Expected output:
- Only `ag-dd6c3e869f79|Vault Nightly Processor|telegram_vault` in the first query (the other two deleted).
- One messaging_group `cli|vault-cron|Vault Cron`.
- One wiring with `per-thread` + `pattern` + `.`.
- One owner role for `cli:vault-cron` on `ag-dd6c3e869f79`.
- `orphan folders gone`.

- [ ] **Step 6: Commit**

```bash
git add scripts/wire-vault-cron.ts
git commit -m "feat(vault): wire-vault-cron.ts — one-time DB wiring + orphan cleanup"
```

---

## Task 9: Update `groups/telegram_vault/CLAUDE.md` with trigger dispatch

**Files:**
- Modify: `groups/telegram_vault/CLAUDE.md`

- [ ] **Step 1: Read the current CLAUDE.md**

```bash
cat groups/telegram_vault/CLAUDE.md
```

Note the existing content (v1 commit `192a392` wrote a 245-line processor spec).

- [ ] **Step 2: Prepend a dispatch section**

Add this block at the very top of `groups/telegram_vault/CLAUDE.md`:

```markdown
# Vault Agent — Trigger Dispatch

Every inbound message begins with a trigger-type header on the first
content line. Switch on it before doing anything else:

| Header | Source | What to do |
|--------|--------|------------|
| `## ASSIGNMENT` | `vault-scan.py` per `@Nando <task>` line | See "Assignment Flow" below. |
| `## PLAN` | `vault-scan.py` per `/plan <topic>` line | See "Plan Flow" below. |
| `## PERSPECTIVES` | `vault-scan.py` per `/perspectives <topic>` line | See "Perspectives Flow" below. |
| `## NIGHTLY` | `vault-nightly.py` at 03:15 daily | Run the nightly processor below. |
| `## WEEKLY` | `vault-weekly.py` Sunday 10:00 | Run the weekly roll-up below. |

The existing nightly/weekly processor instructions below apply to `## NIGHTLY`
and `## WEEKLY` respectively.

## Assignment Flow

1. Parse the message body: it contains `source:`, `line:`, `line_hash:`, and a
   `full_note:` block.
2. Do the assignment. Write your output to
   `vault/Nando/YYYY-MM-DD-<slug>.md`.
3. Use your Edit tool to rewrite the source line in the `source:` file:
   - Original: `- [ ] @Nando <instruction>` (or bare `@Nando ...`)
   - Replace with: `- [x] @Nando <instruction> → [[Nando/YYYY-MM-DD-<slug>]]`
   - The arrow character is `→` (U+2192) and the link uses Obsidian `[[wiki]]`.
4. If the output file already exists (slug collision), append `-2`, `-3`, etc.
5. If the source line has already been edited by a prior run (contains
   `→ [[`), skip step 3 — don't double-write.

## Plan Flow

Like Assignment Flow, but write to `vault/Plans/YYYY-MM-DD-<slug>.md` and
rewrite the source line with `→ [[Plans/YYYY-MM-DD-<slug>]]`.

## Perspectives Flow

Like Assignment Flow, but write to `vault/Perspectives/YYYY-MM-DD-<slug>.md`
and rewrite the source line with `→ [[Perspectives/YYYY-MM-DD-<slug>]]`.

---

(below: existing nightly + weekly processor instructions)
```

- [ ] **Step 3: Commit**

```bash
git add groups/telegram_vault/CLAUDE.md
git commit -m "feat(vault): add trigger-type dispatch section to agent CLAUDE.md"
```

---

## Task 10: Install crontab entries

**Files:**
- None checked in — this is a live machine step.

Cron entries are machine-local, not version controlled. Do this step carefully.

- [ ] **Step 1: Dump current crontab to a file**

```bash
crontab -l > /tmp/crontab.before.$(date +%s)
```

Expected: file created. Inspect it to confirm none of the new entries already exist.

- [ ] **Step 2: Append the new vault-watcher entries**

Append to the current crontab using `crontab -e` or this snippet:

```bash
{ crontab -l; cat <<'EOF'
# vault-watcher (added 2026-04-24)
0 3 * * * /home/claude-agent/nanoclaw/scripts/run-archive-daily-notes.sh >> /tmp/vault-archive.log 2>&1
5 3 * * * /home/claude-agent/nanoclaw/scripts/run-bootstrap-daily-note.sh >> /tmp/vault-bootstrap.log 2>&1
15 3 * * * /home/claude-agent/nanoclaw/scripts/run-vault-nightly.sh >> /tmp/vault-nightly.log 2>&1
0 8-20 * * * /home/claude-agent/nanoclaw/scripts/run-vault-scan.sh >> /tmp/vault-scan.log 2>&1
0 10 * * 0 /home/claude-agent/nanoclaw/scripts/run-vault-weekly.sh >> /tmp/vault-weekly.log 2>&1
EOF
} | crontab -
```

- [ ] **Step 3: Verify**

```bash
crontab -l | grep -E 'vault-(archive|bootstrap|nightly|scan|weekly)'
```

Expected: 5 lines.

- [ ] **Step 4: Manually trigger scan once + inspect nanoclaw logs**

```bash
./scripts/run-vault-scan.sh
tail -30 logs/nanoclaw.log | grep -iE 'vault|inbound|cli'
```

Expected: no scan errors; if any `@Nando` lines exist, nanoclaw logs show inbound events with `platformId: vault-cron`. If the vault is empty of `@Nando` lines the scanner just exits clean.

- [ ] **Step 5: No commit — this step is pure machine config**

Skip the commit. The crontab isn't in the repo.

---

## Task 11: End-to-end smoke test

**Files:**
- None checked in — this is a verification step.

- [ ] **Step 1: Create a test `@Nando` line in today's daily note**

```bash
TODAY=$(date +%F)
echo '- [ ] @Nando write a three-sentence memo titled "smoke test" and save it' >> "$HOME/vault/Daily Notes/$TODAY.md"
```

- [ ] **Step 2: Run the scanner**

```bash
./scripts/run-vault-scan.sh
```

Expected: `scan complete: 1 jobs submitted` in stderr.

- [ ] **Step 3: Monitor nanoclaw logs for ~60 seconds**

```bash
tail -F logs/nanoclaw.log | grep -iE 'vault-cron|ag-dd6c3e869f79|session'
```

Expected (within ~60s): inbound event logged, session resolved, container start (or native agent start if the group is native-mode), outbound reply eventually.

Use Ctrl-C to stop tailing.

- [ ] **Step 4: Verify agent writeback**

```bash
grep -E '@Nando.*smoke test' "$HOME/vault/Daily Notes/$(date +%F).md"
ls "$HOME/vault/Nando/" | tail -5
```

Expected: the source line now contains `→ [[Nando/...]]`; a new file exists under `vault/Nando/` with today's date and a "smoke-test" slug.

- [ ] **Step 5: Re-run scanner — confirm dedup works**

```bash
./scripts/run-vault-scan.sh
```

Expected: `scan complete: 0 jobs submitted` (line is processed).

---

## Task 12: Update memory + backlog

**Files:**
- Modify: `/home/claude-agent/.claude/projects/-home-claude-agent-nanoclaw/memory/v2_swap_complete.md`
- Modify: `/home/claude-agent/.claude/projects/-home-claude-agent-nanoclaw/memory/MEMORY.md`

- [ ] **Step 1: Strike vault-watcher off the backlog; add the two new items**

Edit `v2_swap_complete.md` — in the "Post-swap backlog" line, remove "vault-watcher rebuild (user's #1)" and add two new items: "rebuild per-group nightly summary" and "wire dream-cycle into cron".

- [ ] **Step 2: Create a new memory file for the completed vault-watcher**

Create `/home/claude-agent/.claude/projects/-home-claude-agent-nanoclaw/memory/vault-watcher-v2.md`:

```markdown
---
name: Vault Watcher v2 (cron-driven)
description: v2 vault-watcher is 5 Python scripts + 1 TS wiring script driven by cron and the CLI socket; replaces v1's 1212-line Node module
type: project
---

v2's vault-watcher is NOT a long-running Node module. It's cron-driven Python scripts under `scripts/` that inject messages into a single vault agent (`ag-dd6c3e869f79`, Sonnet) via `data/cli.sock`.

Spec: `docs/superpowers/specs/2026-04-24-vault-watcher-design.md`
Plan: `docs/superpowers/plans/2026-04-24-vault-watcher.md`

**Why:** v1's Node module existed because v1 owned filesystem-IPC timers. v2's CLI socket + cron eliminates that need. Simpler to debug, ~500 LOC vs v1's 1212.

**How to apply:**
- Triggers flow: cron → `run-*.sh` → `*.py` → `scripts/lib/send_cli_message.py` → `cli.sock` → router → messaging_group `cli/vault-cron` → agent_group `ag-dd6c3e869f79`.
- Every prompt starts with a trigger-type header (`## ASSIGNMENT`, `## NIGHTLY`, `## WEEKLY`, `## PLAN`, `## PERSPECTIVES`). Dispatch in the agent's CLAUDE.md.
- Agent is responsible for source-line writeback. Scanner's dedup (`data/vault-scan-state.db`) tolerates up to 3 failures per line per 24h before blocking.
- Deleted agent_groups during rebuild: `ag-c795846fbaf3` (Vault Assignments) and `ag-7b1075557b60` (Vault Haiku Extractor). Only `ag-dd6c3e869f79` remains.
- Cron entries are NOT in git — see Task 10 of the plan for the crontab block to install on a fresh host.
```

- [ ] **Step 3: Add pointer to MEMORY.md**

Under "Active Implementation Work" replace the v2_swap_complete line's "(vault-watcher #1)" note and add the new topic file.

- [ ] **Step 4: No git commit** — memory files live outside the repo.

---

## Self-Review Checklist (ran before handoff)

1. **Spec coverage:**
   - ✅ Five cron scripts: Tasks 2, 3, 5, 6
   - ✅ DB wiring + orphan cleanup: Task 8
   - ✅ Agent dispatch: Task 9
   - ✅ Cron install: Task 10
   - ✅ Smoke test: Task 11
   - ✅ State DB dedup: Task 4
   - ✅ Test infra: Task 1
   - ✅ Memory update: Task 12

2. **Placeholder scan:** no TBD/TODO/"implement later" found. All steps contain the actual code, commands, or expected output an engineer needs.

3. **Type consistency:**
   - `send_cli_message.send(channel_type, platform_id, text, thread_id, socket_path)` — matches helper's signature (verified against `scripts/lib/send_cli_message.py`).
   - `ScanState` methods `should_submit`, `record_submit`, `clear` — consistent across Tasks 4 and 5.
   - `find_jobs_in_text(text, file_path)` — single signature used throughout Task 5.
   - `PROCESSED_MARKER = "→ [["` — same constant in parser and writeback policy.

4. **Expected LOC roughly tracks spec estimate:** spec says ~500 LOC; plan's code blocks sum to ~600 LOC including tests. Within range.
