"""
Shared TC (Trend Continuation) Momentum implementation for live bots.

Extracted from eur-rotation.py — the more recent live version. Math is identical
to pension-allocation.py's implementation (they were already aligned per the
2026-03-09 alignment work). Backtest has a separate monthly-data variant in
firstprinciples/common.py (`raw_mom`) — not the same signal, do not unify.

tc_trend_window=20 is hardcoded as the default because changing it would
invalidate the 60yr backtest.
"""
import numpy as np
from datetime import timedelta


def calc_tc_momentum(data, ticker, as_of_date, tc_trend_window=20):
    """
    TC Momentum.

    - Formation period: trading days 22–252 (skip most recent 21)
    - Daily log returns weighted by trend continuation signal
    - Acceleration days (same direction as trailing trend AND magnitude >=
      avg daily): weight 2.0; all other days: weight 1.0
    - Signal = (Σ weight × log_return) / (Σ weight) × formation_days × 100

    `data` can be a DataFrame (then `ticker` is a column name) or a Series
    (then pass `ticker=None`).

    Returns (tc_momentum, info) or (None, None). `info` keys:
      tc_ratio, tc_days, counter_days, trend_window
    """
    if ticker is not None:
        if ticker not in data.columns:
            return None, None
        s = data[ticker].dropna()
    else:
        s = data.dropna()

    s = s[s.index <= as_of_date]
    if len(s) < 280:
        return None, None

    log_returns = np.log(s / s.shift(1)).dropna()
    if len(log_returns) < 252:
        return None, None

    formation_end = len(log_returns) - 21
    formation_start = len(log_returns) - 252
    if formation_start < 0:
        formation_start = 0

    data_start = formation_start - tc_trend_window
    if data_start < 0:
        data_start = 0

    all_rets = log_returns.iloc[data_start:formation_end]
    form_offset = formation_start - data_start

    if len(all_rets) < form_offset + 1:
        return None, None

    weighted_sum = 0.0
    weight_sum = 0.0
    accel_count = 0
    other_count = 0
    formation_days = 0

    for i in range(form_offset, len(all_rets)):
        if i < tc_trend_window:
            continue
        daily_ret = all_rets.iloc[i]
        trailing_window = all_rets.iloc[i - tc_trend_window:i]
        trailing_trend = trailing_window.sum()
        avg_daily_ret = trailing_trend / tc_trend_window

        same_sign = (daily_ret > 0 and trailing_trend > 0) or (daily_ret < 0 and trailing_trend < 0)
        exceeds_avg = abs(daily_ret) >= abs(avg_daily_ret)

        if same_sign and exceeds_avg:
            weight = 2.0
            accel_count += 1
        else:
            weight = 1.0
            other_count += 1

        weighted_sum += daily_ret * weight
        weight_sum += weight
        formation_days += 1

    if weight_sum == 0 or formation_days == 0:
        return None, None

    tc_momentum = (weighted_sum / weight_sum) * formation_days * 100
    tc_ratio = accel_count / (accel_count + other_count) if (accel_count + other_count) > 0 else 0
    return tc_momentum, {
        'tc_ratio': tc_ratio,
        'tc_days': accel_count,
        'counter_days': other_count,
        'trend_window': tc_trend_window,
    }
