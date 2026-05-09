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

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> "ScanState":
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        self.close()
