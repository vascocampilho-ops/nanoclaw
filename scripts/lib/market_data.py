"""
Yahoo Finance data downloader shared between live bots.

Replaces the previous bare `except Exception: continue` that swallowed errors
silently. Returns (DataFrame, missing) where `missing` is a list of
(ticker, error_message). Callers should log + alert if len(missing) > 2.
"""
from datetime import datetime, timedelta
import requests
import pandas as pd

_YAHOO_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
_HEADERS = {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)'}
_TIMEOUT = 10


def download_yahoo_data(tickers, as_of_date=None, history_days=1500):
    if as_of_date is None:
        as_of_date = datetime.now()
    start_ts = int((as_of_date - timedelta(days=history_days)).timestamp())
    end_ts = int(as_of_date.timestamp())

    frames = {}
    missing = []
    for t in tickers:
        try:
            url = _YAHOO_URL.format(ticker=t)
            params = {
                'period1': start_ts, 'period2': end_ts,
                'interval': '1d', 'includePrePost': 'false', 'events': 'div,splits'
            }
            r = requests.get(url, params=params, headers=_HEADERS, timeout=_TIMEOUT)
            if r.status_code != 200:
                missing.append((t, f"http {r.status_code}"))
                continue
            j = r.json()
            res = j.get('chart', {}).get('result', [{}])[0]
            ts = res.get('timestamp')
            closes = res.get('indicators', {}).get('quote', [{}])[0].get('close')
            if not ts or not closes:
                missing.append((t, "empty payload"))
                continue
            idx = [datetime.fromtimestamp(x) for x in ts]
            s = pd.Series(closes, index=idx, name=t).ffill()
            frames[t] = s
        except Exception as e:
            missing.append((t, str(e)))
            continue

    if not frames:
        raise Exception("No data downloaded.")
    return pd.DataFrame(frames), missing
