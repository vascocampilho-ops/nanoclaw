"""Shared pytest fixtures for vault-watcher script tests."""
from __future__ import annotations

import os
import queue
import socket
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import pytest


@pytest.fixture
def tmp_vault(tmp_path: Path) -> Path:
    """A fresh vault tree with Daily Notes/, Projects/, Templates/, Archive/, Nando/."""
    (tmp_path / "Daily Notes").mkdir()
    (tmp_path / "Daily Notes" / "Archive").mkdir()
    (tmp_path / "Projects").mkdir()
    (tmp_path / "Templates").mkdir()
    (tmp_path / "Nando").mkdir()
    return tmp_path


@dataclass
class MockCliSocket:
    """Handle yielded by the mock_cli_socket fixture.

    `path` is the socket file path.
    `received` is a Queue of JSON lines (one per client write).
    Use `wait_for(n)` to block until n messages have arrived.
    """

    path: Path
    received: "queue.Queue[str]"

    def wait_for(self, n: int, timeout: float = 2.0) -> list[str]:
        """Return the next n messages, blocking up to `timeout` seconds total.

        Raises TimeoutError if fewer than n arrive within timeout.
        """
        deadline = time.monotonic() + timeout
        out: list[str] = []
        for _ in range(n):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(
                    f"only got {len(out)}/{n} messages within {timeout}s"
                )
            try:
                out.append(self.received.get(timeout=remaining))
            except queue.Empty as e:
                raise TimeoutError(
                    f"only got {len(out)}/{n} messages within {timeout}s"
                ) from e
        return out

    def drain(self) -> list[str]:
        """Return all messages received so far without blocking."""
        out: list[str] = []
        while True:
            try:
                out.append(self.received.get_nowait())
            except queue.Empty:
                return out


@pytest.fixture
def mock_cli_socket(tmp_path: Path) -> Iterator[MockCliSocket]:
    """A Unix socket that records every JSON line it receives.

    Yields a MockCliSocket with `.path`, `.received` (Queue), and
    `.wait_for(n)` / `.drain()` helpers. The server auto-closes on teardown.
    """
    sock_path = tmp_path / "cli.sock"
    received: "queue.Queue[str]" = queue.Queue()
    stop = threading.Event()
    ready = threading.Event()

    def _serve() -> None:
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            srv.bind(str(sock_path))
            srv.listen(5)
            srv.settimeout(0.2)
            ready.set()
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
                            received.put(line.decode("utf-8"))
        finally:
            srv.close()
            try:
                os.unlink(sock_path)
            except FileNotFoundError:
                pass

    thread = threading.Thread(target=_serve, daemon=True)
    thread.start()
    if not ready.wait(timeout=2.0):
        stop.set()
        thread.join(timeout=1.0)
        raise RuntimeError("mock_cli_socket server failed to become ready")

    try:
        yield MockCliSocket(path=sock_path, received=received)
    finally:
        stop.set()
        thread.join(timeout=2.0)
