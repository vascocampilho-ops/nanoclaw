"""Tests for scripts/monthly-outcomes-trigger.py."""
from __future__ import annotations

import importlib.util
import sys
from datetime import date
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "monthly-outcomes-trigger.py"


def _load():
    spec = importlib.util.spec_from_file_location("monthly_outcomes_trigger", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["monthly_outcomes_trigger"] = mod
    spec.loader.exec_module(mod)
    return mod


def test_is_first_of_month_true_on_day_one():
    mod = _load()
    assert mod.is_first_of_month(date(2026, 5, 1)) is True
    assert mod.is_first_of_month(date(2026, 1, 1)) is True


def test_is_first_of_month_false_on_other_days():
    mod = _load()
    assert mod.is_first_of_month(date(2026, 5, 2)) is False
    assert mod.is_first_of_month(date(2026, 4, 30)) is False


def test_previous_month_token_basic():
    mod = _load()
    assert mod.previous_month_token(date(2026, 5, 1)) == "2026-04"
    assert mod.previous_month_token(date(2026, 5, 15)) == "2026-04"


def test_previous_month_token_january_rolls_back_year():
    mod = _load()
    assert mod.previous_month_token(date(2026, 1, 1)) == "2025-12"


def test_build_ping_message_contains_wikilink_and_command():
    mod = _load()
    msg = mod.build_ping_message("2026-04")
    assert "[[Outcomes/2026-04]]" in msg
    assert "/monthly-outcomes" in msg
    assert "skip" in msg.lower()
