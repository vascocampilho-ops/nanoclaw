"""
Pension Account Adaptive Allocation Calculator — TC Hybrid (aligned to EUR methodology)

- 50% locked in guaranteed capital (earns cash-like returns)
- 50% investable portion with 3-regime allocation strategy

3-Regime Strategy:
1. FULL OFFENSE (100/0): best equity TC > best defensive TC
2. MODERATE (60/40): equity TC > cash floor AND defensive TC > cash floor
3. DEFENSIVE (40/60): otherwise

Regime Detection & Fund Selection both use TC Momentum (aligned to EUR methodology):
- Formation period: trading days 22–252 (skip most recent 21)
- Log returns weighted by trend continuation signal
- Acceleration days (same direction as 20-day trend AND magnitude >= avg): weight 2.0
- All other days: weight 1.0
- Signal = (Σ weight × log_return) / (Σ weight) × formation_days × 100

Fund Selection:
- Offensive in full_offense: TC-Calmar (TC momentum / max drawdown)
- Offensive in moderate/defensive: TC-UPI (TC momentum / Ulcer Index)
- Defensive: UPI = raw 12m / Ulcer Index

Cash floor: max(cash TC momentum, 0)
"""

from datetime import datetime, timedelta
import os
import sys

try:
    import pandas as pd
    import numpy as np
except ImportError:
    print("Error: pandas and numpy are required. pip install pandas numpy", file=sys.stderr)
    sys.exit(1)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib.tc_momentum import calc_tc_momentum as _shared_calc_tc_momentum
from lib.market_data import download_yahoo_data
from lib.live_config import TC_TREND_WINDOW, LOOKBACK_MONTHS


class PensionAllocationCalculator:
    def __init__(self):
        self.offensive_funds = {
            '2B7J.DE': 'iShares MSCI World SRI',
            'EUNK.DE': 'iShares Core MSCI Europe',
            'ISED.AS': 'iShares MSCI Europe SRI',
        }
        self.defensive_funds = {
            'IS05.DE': 'iShares € Govt Bond 20yr',
            'IBCI.DE': 'iShares € Inflation Linked',
            'IEGA.AS': 'iShares Core € Govt Bond',
            'IEAA.L': 'iShares Core € Corp Bond',
        }
        self.cash_ticker = '0P00001QBY.F'

        self.locked_portion = 0.5
        self.tc_trend_window = TC_TREND_WINDOW
        self.lookback_months = LOOKBACK_MONTHS

    def parse_query_date(self, query_text):
        import re
        q = (query_text or '').lower()
        months = {
            'january': 1, 'jan': 1, 'february': 2, 'feb': 2,
            'march': 3, 'mar': 3, 'april': 4, 'apr': 4, 'may': 5,
            'june': 6, 'jun': 6, 'july': 7, 'jul': 7, 'august': 8,
            'aug': 8, 'september': 9, 'sep': 9, 'sept': 9,
            'october': 10, 'oct': 10, 'november': 11, 'nov': 11,
            'december': 12, 'dec': 12,
        }
        for name, num in months.items():
            p1 = rf"\b(\d{{1,2}})\s+{name}(?:,?\s+(\d{{4}}))?"
            p2 = rf"\b{name}\s+(\d{{1,2}})(?:,?\s+(\d{{4}}))?"
            m = re.search(p1, q) or re.search(p2, q)
            if m:
                day = int(m.group(1))
                year = int(m.group(2)) if m.group(2) else datetime.now().year
                try:
                    return datetime(year, num, day)
                except ValueError:
                    pass
        m = re.search(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b", query_text or '')
        if m:
            try:
                return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            except ValueError:
                pass
        return None

    def download_data(self, as_of_date=None):
        all_tickers = (
            list(self.offensive_funds.keys()) +
            list(self.defensive_funds.keys()) +
            [self.cash_ticker]
        )
        df, missing = download_yahoo_data(all_tickers, as_of_date=as_of_date, history_days=800)
        if missing:
            for t, err in missing:
                print(f"[pension-allocation] missing {t}: {err}", file=sys.stderr)
            if len(missing) > 2:
                print(f"[pension-allocation] ALERT: {len(missing)} tickers failed to download", file=sys.stderr)
        return df

    def calc_tc_momentum(self, data_or_series, ticker_or_none, as_of_date):
        tc_mom, _ = _shared_calc_tc_momentum(
            data_or_series, ticker_or_none, as_of_date,
            tc_trend_window=self.tc_trend_window,
        )
        return tc_mom

    def calc_raw_momentum(self, data_or_series, ticker_or_none, as_of_date):
        if ticker_or_none is not None:
            if ticker_or_none not in data_or_series.columns:
                return None
            s = data_or_series[ticker_or_none].dropna()
        else:
            s = data_or_series.dropna()
        s = s[s.index <= as_of_date]
        lb_days = self.lookback_months * 30
        min_days = int(self.lookback_months * 21) + 30
        if len(s) < min_days:
            return None
        cur_p = s.iloc[-1]
        cur_d = s.index[-1]
        target = cur_d - timedelta(days=lb_days)
        sb = s[s.index <= target]
        if len(sb) == 0:
            return None
        return (cur_p / sb.iloc[-1] - 1.0) * 100.0

    def calc_risk_metrics(self, data_or_series, ticker_or_none, as_of_date, tc_mom):
        """Max drawdown, Ulcer Index, TC-Calmar, TC-UPI, raw UPI"""
        if ticker_or_none is not None:
            if ticker_or_none not in data_or_series.columns:
                return None
            s = data_or_series[ticker_or_none].dropna()
        else:
            s = data_or_series.dropna()
        s = s[s.index <= as_of_date]
        last_year = s[s.index >= (as_of_date - timedelta(days=365))]
        if len(last_year) < 100:
            return None

        dd = last_year / last_year.cummax() - 1.0
        max_dd = float(abs(dd.min()))
        dd_pct = dd * 100.0
        ulcer = float(np.sqrt(np.mean(np.square(dd_pct))))

        raw_mom = self.calc_raw_momentum(data_or_series, ticker_or_none, as_of_date)

        tc_calmar = (tc_mom / max_dd) if (tc_mom and max_dd > 0) else 0.0
        tc_upi = (tc_mom / ulcer) if (tc_mom and ulcer > 0) else 0.0
        raw_upi = (raw_mom / ulcer) if (raw_mom is not None and ulcer > 0) else 0.0

        return {
            'max_dd': max_dd,
            'ulcer': ulcer,
            'raw_mom': raw_mom,
            'tc_calmar': tc_calmar,
            'tc_upi': tc_upi,
            'raw_upi': raw_upi,
        }

    def calculate_allocation(self, data, as_of_date=None):
        if as_of_date is None:
            as_of_date = datetime.now()
        data = data[data.index <= as_of_date]

        # --- Offensive funds ---
        off_info = {}
        for ticker in self.offensive_funds:
            tc = self.calc_tc_momentum(data, ticker, as_of_date)
            if tc is None:
                continue
            risk = self.calc_risk_metrics(data, ticker, as_of_date, tc)
            if risk is None:
                continue
            off_info[ticker] = {'tc': tc, **risk}

        # --- Defensive funds ---
        def_info = {}
        for ticker in self.defensive_funds:
            tc = self.calc_tc_momentum(data, ticker, as_of_date)
            if tc is None:
                continue
            risk = self.calc_risk_metrics(data, ticker, as_of_date, tc)
            if risk is None:
                continue
            def_info[ticker] = {'tc': tc, **risk}

        if not off_info:
            raise Exception("Could not compute offensive fund data.")
        if not def_info:
            raise Exception("Could not compute defensive fund data.")

        # --- Cash floor (TC, aligned to EUR) ---
        cash_tc = self.calc_tc_momentum(data, self.cash_ticker, as_of_date)
        cash_raw = self.calc_raw_momentum(data, self.cash_ticker, as_of_date)
        if cash_tc is None:
            cash_tc = 0.0
        if cash_raw is None:
            cash_raw = 0.0
        cash_floor = max(0.0, cash_tc)

        # --- Regime detection (TC-based) ---
        best_off_ticker = max(off_info, key=lambda t: off_info[t]['tc'])
        best_off_tc = off_info[best_off_ticker]['tc']

        best_def_ticker = max(def_info, key=lambda t: def_info[t]['tc'])
        best_def_tc = def_info[best_def_ticker]['tc']

        defensive_beats_floor = best_def_tc > cash_floor

        if best_off_tc > best_def_tc:
            mode = 'full_offense'
        elif best_off_tc > cash_floor and defensive_beats_floor:
            mode = 'moderate'
        else:
            mode = 'defensive'

        # --- Fund selection (TC scoring) ---
        if mode == 'full_offense':
            best_off = max(off_info, key=lambda t: off_info[t]['tc_calmar'])
            scoring = 'TC-Calmar'
        else:
            best_off = max(off_info, key=lambda t: off_info[t]['tc_upi'])
            scoring = 'TC-UPI'

        if defensive_beats_floor:
            best_def = max(def_info, key=lambda t: def_info[t]['raw_upi'])
            using_cash = False
        else:
            best_def = 'CASH'
            using_cash = True

        splits = {'full_offense': (1.0, 0.0), 'moderate': (0.6, 0.4), 'defensive': (0.4, 0.6)}
        eq_w, def_w = splits[mode]

        return {
            'date': as_of_date.strftime('%Y-%m-%d'),
            'mode': mode,
            'eq_w': eq_w, 'def_w': def_w,
            'best_off': best_off, 'best_def': best_def,
            'scoring': scoring,
            'off_info': off_info,
            'def_info': def_info,
            'best_off_tc': best_off_tc,
            'best_def_tc': best_def_tc,
            'cash_tc': cash_tc,
            'cash_raw': cash_raw,
            'cash_floor': cash_floor,
            'defensive_beats_floor': defensive_beats_floor,
            'using_cash': using_cash,
        }

    def format_output(self, r):
        out = []
        def w(s=''): out.append(s)

        mode_label = {'full_offense': '📈 *FULL OFFENSE* (100/0)',
                      'moderate': '⚡ *MODERATE* (60/40)',
                      'defensive': '🛡️ *DEFENSIVE* (40/60)'}[r['mode']]

        w('*Pension Account — TC Allocation*')
        w(f"Date: {r['date']}")
        w(f"Regime: {mode_label}")
        w()

        # Investable sleeve
        w('*Investable (50% of total)*')
        if r['eq_w'] > 0:
            name = self.offensive_funds.get(r['best_off'], r['best_off'])
            w(f"• {r['eq_w']*100:.0f}% → {r['best_off']} ({name})")
        if r['def_w'] > 0:
            if r['best_def'] == 'CASH':
                w(f"• {r['def_w']*100:.0f}% → Cash")
            else:
                name = self.defensive_funds.get(r['best_def'], r['best_def'])
                w(f"• {r['def_w']*100:.0f}% → {r['best_def']} ({name})")
        w('*Locked (50% of total)*')
        w('• 100% → Guaranteed capital')
        total_eq = r['eq_w'] * 50
        total_def = r['def_w'] * 50 + 50
        w(f"\nTotal: {total_eq:.0f}% equity / {total_def:.0f}% defensive+guaranteed")
        w()
        w('—')
        w()

        # Regime
        w('*A. Regime (TC Momentum)*')
        w(f"Best equity TC: {r['best_off_tc']:+.2f}% ({r['best_off_tc'] > r['best_def_tc'] and '> def' or '≤ def'})")
        w(f"Best defensive TC: {r['best_def_tc']:+.2f}%")
        w(f"Cash TC: {r['cash_tc']:+.2f}% | Raw: {r['cash_raw']:+.2f}% | Floor: {r['cash_floor']:+.2f}%")
        w()

        if r['mode'] == 'full_offense':
            w(f"→ Equity TC {r['best_off_tc']:+.2f}% > Defensive TC {r['best_def_tc']:+.2f}% = *FULL OFFENSE*")
        elif r['mode'] == 'moderate':
            w(f"→ Equity TC > floor & defensive TC > floor = *MODERATE*")
        else:
            if not r['defensive_beats_floor']:
                w(f"→ Defensive TC {r['best_def_tc']:+.2f}% ≤ floor {r['cash_floor']:+.2f}% = *DEFENSIVE*")
            else:
                w(f"→ Equity TC {r['best_off_tc']:+.2f}% ≤ floor {r['cash_floor']:+.2f}% = *DEFENSIVE*")
        w()

        # Offensive ranking
        w(f"*B. Equity Funds ({r['scoring']})*")
        sort_key = 'tc_calmar' if r['mode'] == 'full_offense' else 'tc_upi'
        for t, info in sorted(r['off_info'].items(), key=lambda x: x[1][sort_key], reverse=True):
            name = self.offensive_funds.get(t, t)
            sel = ' 🏆' if t == r['best_off'] else ''
            w(f"• {name}{sel} | TC {info['tc']:+.1f}% | {sort_key.upper()} {info[sort_key]:.2f}")
        w()

        # Defensive ranking
        w('*C. Defensive Funds (raw UPI)*')
        for t, info in sorted(r['def_info'].items(), key=lambda x: x[1]['raw_upi'], reverse=True):
            name = self.defensive_funds.get(t, t)
            sel = ' 🏆' if t == r['best_def'] else ''
            w(f"• {name}{sel} | TC {info['tc']:+.1f}% | Raw {info['raw_mom']:+.1f}% | UPI {info['raw_upi']:.2f}")
        if r['using_cash']:
            w('⚠️ No defensive beats floor → using Cash')
        w(f"Floor: {r['cash_floor']:+.2f}% (cash TC)")

        return '\n'.join(out)

    def run(self, as_of_date=None):
        data = self.download_data(as_of_date=as_of_date)
        results = self.calculate_allocation(data, as_of_date=as_of_date)
        print(self.format_output(results))


if __name__ == '__main__':
    bot = PensionAllocationCalculator()
    as_of = None
    if len(sys.argv) > 1:
        as_of = bot.parse_query_date(' '.join(sys.argv[1:]))
    bot.run(as_of_date=as_of)
