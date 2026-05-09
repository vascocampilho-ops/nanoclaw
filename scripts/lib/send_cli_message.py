#!/usr/bin/env python3
"""Send a message to a wired NanoClaw channel via the host CLI socket.

Replaces the v1 IPC-folder injection pattern. The host CLI adapter
(`src/channels/cli.ts`) listens on `data/cli.sock` with 0600 perms. A
one-shot admin connection with a `to` address injects a message into
any wired channel without evicting an interactive chat client.

Usable as a library (`from send_cli_message import send`) or as a CLI:
    python3 send_cli_message.py <channelType> <platformId> <threadId|""> <text>
"""

from __future__ import annotations

import json
import os
import socket
import sys
from pathlib import Path


def _default_socket_path() -> Path:
    here = Path(__file__).resolve()
    return here.parent.parent.parent / "data" / "cli.sock"


def send(
    channel_type: str,
    platform_id: str,
    text: str,
    thread_id: str | None = None,
    socket_path: Path | None = None,
    sender_id: str | None = None,
) -> None:
    """Inject a message into a wired channel via the CLI admin socket.

    `sender_id` sets the inbound event's user identity; defaults to the
    cli channel's default (`cli:local`). Pass an explicit sender when the
    target messaging group has `unknown_sender_policy='strict'` and the
    cron user has been granted a role scoped to the target agent group
    (e.g. `sender_id='cli:vault-cron'`).
    """
    sock_path = socket_path or _default_socket_path()
    if not sock_path.exists():
        raise FileNotFoundError(
            f"CLI socket not found at {sock_path} — is nanoclaw running?"
        )

    payload: dict = {
        "text": text,
        "to": {
            "channelType": channel_type,
            "platformId": platform_id,
            "threadId": thread_id or None,
        },
    }
    if sender_id is not None:
        payload["senderId"] = sender_id

    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.connect(str(sock_path))
        s.sendall((json.dumps(payload) + "\n").encode("utf-8"))
        s.shutdown(socket.SHUT_WR)


def _main() -> int:
    if len(sys.argv) < 5:
        print(
            f"Usage: {sys.argv[0]} <channelType> <platformId> <threadId|\"\"> <text>",
            file=sys.stderr,
        )
        return 2

    channel_type, platform_id, thread_id, text = sys.argv[1:5]
    try:
        send(channel_type, platform_id, text, thread_id or None)
    except FileNotFoundError as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"Error: CLI socket connection failed: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(_main())
