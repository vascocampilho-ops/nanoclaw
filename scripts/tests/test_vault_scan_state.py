"""Tests for scripts/lib/vault_scan_state.py."""
from __future__ import annotations

import importlib.util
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
    state.close()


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


def test_state_persists_across_instances(tmp_path: Path) -> None:
    """A fresh ScanState on the same DB sees prior submits."""
    mod = _load_module()
    db = tmp_path / "state.db"
    s1 = mod.ScanState(db)
    for _ in range(3):
        s1.record_submit("notes/foo.md", "abcd1234")
    s1.close()

    s2 = mod.ScanState(db)
    assert s2.should_submit("notes/foo.md", "abcd1234") is False
    s2.close()


def test_window_boundary_exactly_24h_still_blocks(tmp_path: Path) -> None:
    """At exactly first_submit_ts + BLOCK_WINDOW_SECONDS, submission is still blocked."""
    mod = _load_module()
    state = mod.ScanState(tmp_path / "state.db", now_fn=lambda: 1000.0)
    for _ in range(3):
        state.record_submit("notes/foo.md", "abcd1234")
    # Exactly 24h later — policy blocks up to and including 24h.
    state.now_fn = lambda: 1000.0 + mod.BLOCK_WINDOW_SECONDS
    assert state.should_submit("notes/foo.md", "abcd1234") is False
    # 1 second past the boundary — unblocks.
    state.now_fn = lambda: 1000.0 + mod.BLOCK_WINDOW_SECONDS + 1.0
    assert state.should_submit("notes/foo.md", "abcd1234") is True
    state.close()
