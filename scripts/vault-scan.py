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
from typing import Iterator

HERE = Path(__file__).resolve().parent
LIB = HERE / "lib"


# Load sibling libs without requiring scripts/ to be a Python package.
def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


vault_scan_state = _load("vault_scan_state", LIB / "vault_scan_state.py")
send_cli_message = _load("send_cli_message", LIB / "send_cli_message.py")

log = logging.getLogger("vault-scan")


def _fence_for(text: str) -> str:
    """Return a backtick fence that cannot appear in `text`."""
    longest = max((len(m) for m in re.findall(r"`+", text)), default=0)
    return "`" * max(3, longest + 1)

# Writeback marker: "→ [[path]]" at end-of-line (optionally followed by whitespace).
PROCESSED_MARKER_RE = re.compile(r"→\s*\[\[[^\]]+\]\]\s*$")

# Open assignment: either no checkbox, or an unchecked one.
ASSIGN_OPEN_RE = re.compile(r"^(?:\s*-\s*\[ \]\s*)?@Nando\b\s*:?\s*(.+)$")
# A checked assignment without the writeback marker — anomaly, skip with warning.
ASSIGN_CHECKED_RE = re.compile(r"^\s*-\s*\[[xX]\]\s*@Nando\b\s*:?\s*(.+)$")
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
    """Parse a markdown string, yielding one Job per job line."""
    fp = file_path or Path("<text>")
    for idx, raw_line in enumerate(text.splitlines(), start=1):
        line = raw_line.rstrip("\n")
        if PROCESSED_MARKER_RE.search(line):
            continue
        if ASSIGN_CHECKED_RE.match(line):
            # Checked without writeback marker — anomaly. Skip.
            log.warning(
                "skipping anomalous [x] @Nando line (missing writeback marker): %s",
                line[:80],
            )
            continue
        m = ASSIGN_OPEN_RE.match(line)
        if m:
            instruction = m.group(1).strip().lstrip(":").strip()
            if not instruction:
                continue
            yield Job("assignment", fp, idx, line, instruction)
            continue
        m = PLAN_RE.match(line)
        if m:
            instruction = m.group(1).strip()
            if not instruction:
                continue
            yield Job("plan", fp, idx, line, instruction)
            continue
        m = PERSPECTIVES_RE.match(line)
        if m:
            instruction = m.group(1).strip()
            if not instruction:
                continue
            yield Job("perspectives", fp, idx, line, instruction)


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
    full_note = job.file_path.read_text(encoding="utf-8", errors="replace")
    fence = _fence_for(full_note)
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
        f"{fence}\n{full_note}\n{fence}\n\n"
        f"{output_hint}"
    )


def run(
    vault: Path,
    socket_path: Path,
    state_db: Path,
) -> int:
    submitted = 0
    with vault_scan_state.ScanState(state_db) as state:
        for fp in iter_source_files(vault):
            text = fp.read_text()
            for job in find_jobs_in_text(text, file_path=fp):
                key = str(job.file_path.relative_to(vault))
                # The clear-on-writeback semantic is enforced purely by
                # find_jobs_in_text skipping any line containing
                # PROCESSED_MARKER — those lines never reach here so they
                # never trigger a new submit (which is effectively equivalent
                # to the dedup state being cleared for that line). We do NOT
                # call state.clear() here: doing so would nuke the submit
                # counter on every scan and defeat the rate-limit dedup.

                if not state.should_submit(key, job.line_hash):
                    log.warning(
                        "skipping (3+ submits in 24h): %s:%d %s",
                        key, job.line_number, job.original_line[:60],
                    )
                    continue

                prompt = build_prompt(job, vault)
                thread_id = f"{job.kind}-{fp.stem}-{job.line_hash}"
                try:
                    send_cli_message.send(
                        channel_type="cli",
                        platform_id="vault-cron",
                        text=prompt,
                        thread_id=thread_id,
                        socket_path=socket_path,
                        sender_id="cli:vault-cron",
                    )
                except FileNotFoundError as e:
                    log.error("CLI socket missing, skipping job %s: %s", key, e)
                    continue  # don't record_submit — try again next scan
                except OSError as e:
                    log.error("CLI socket send failed for %s: %s", key, e)
                    continue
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
        default=str(HERE.parent / "data" / "cli.sock"),
        help="Path to CLI socket",
    )
    parser.add_argument(
        "--state-db",
        default=str(HERE.parent / "data" / "vault-scan-state.db"),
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
