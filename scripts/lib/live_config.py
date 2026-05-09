"""
Constants shared by live bots (eur-rotation, pension-allocation).

Only constants that are LEGITIMATELY shared live here. Bot-specific values
(regime_splits, defensive_n, ETF lists, trigger asset, overlay flag) stay in
their bot files because they are intentionally different.

TC_TREND_WINDOW=20 is load-bearing: changing it invalidates the 60yr backtest.
"""

TC_TREND_WINDOW = 20
LOOKBACK_MONTHS = 12
