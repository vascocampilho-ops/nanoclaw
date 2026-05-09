"""
EUR Adaptive 3-Regime Factor Rotation — TC Hybrid Version

Key changes from original bot:
- Uses Acceleration TC momentum instead of MTF penalty for regime detection
- Offensive sleeve: Uses TC momentum in UPI/Calmar scoring
- Defensive sleeve: Uses 12m return in UPI scoring
- TC hurdle for defensives: must have TC momentum > raw cash floor
- Spread Reversion Overlay: ±10% tilt based on signed TC-Raw spread percentile

Spread Reversion Overlay (+0.74%/yr, 79% win rate):
- Offensive tilt (+10%): When spread percentile <= sliding threshold (TC << Raw, expect bounce)
  - Threshold slides: 5% (bear) → 15% (range) → 20% (bull) → 30% (strong bull)
- Defensive tilt (-10%): When spread percentile >= 85% AND momentum < 0%
  - Only in weak markets to avoid fighting bull trends

Trend Continuation (TC) Momentum (2.0/1.0):
- Formation period: trading days 22–252 (skip most recent 21 trading days)
- Daily log returns weighted by trend continuation signal
- Acceleration days (same direction + magnitude >= avg daily): weight 2.0
- All other days: weight 1.0
- Uses 20-day sliding trend window
"""

from datetime import datetime, timedelta
import json
import math
import os
import sys

try:
    import pandas as pd
    import numpy as np
except ImportError:
    print("Error: pandas and numpy are required. Install with: pip install pandas numpy", file=sys.stderr)
    sys.exit(1)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib.tc_momentum import calc_tc_momentum as _shared_calc_tc_momentum
from lib.market_data import download_yahoo_data
from lib.live_config import TC_TREND_WINDOW, LOOKBACK_MONTHS


class EURTCHybridRotation:
    def __init__(self):
        self.offensive_factors = {
            'IS3R.DE': 'MSCI World Momentum Factor',
            'IS3Q.DE': 'MSCI World Quality Factor',
            'IS3S.DE': 'MSCI World Value Factor',
            'IUSN.DE': 'MSCI World Small Cap',
            'VGWE.DE': 'Vanguard FTSE All-World High Dividend',
        }
        self.defensive_tickers = {
            'XGDU.DE': 'Physical Gold EUR',
            'IS0E.DE': 'Gold Miners EUR',
            'SXRS.DE': 'iShares Diversified Commodity Swap',
            'IBCI.DE': 'EUR Inflation-Linked Bonds',
            'IBCL.DE': 'iShares EUR Govt Bond 15-30yr',
            'PJEU.DE': 'Invesco Euro Cash 3 Months UCITS ETF Acc',
        }
        self.trigger_asset = 'VWCE.DE'
        self.core_candidates = {
            'EUNL.DE': 'iShares Core MSCI World',
            'VWCE.DE': 'Vanguard FTSE All-World',
        }
        self.default_core = 'EUNL.DE'
        self.core_spread_window = 36
        self.core_switch_threshold = 0.3
        self.cash_asset = 'PJEU.DE'
        self.regime_splits = {
            'offensive': (0.70, 0.30),
            'intermediate': (0.50, 0.50),
            'defensive': (0.30, 0.70),
        }
        self.offensive_lookback = LOOKBACK_MONTHS
        self.defensive_lookback = LOOKBACK_MONTHS
        self.n_defensive = 2
        self.core_weight = 0.40
        self.tc_trend_window = TC_TREND_WINDOW
        self.use_spread_reversion_overlay = False  # disabled: consistently hurts Calmar/UPI (backtest 2026-03-09)
        self.regime_tilt_amount = 0.10
        self.historical_signed_spreads = []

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
        tickers = list(dict.fromkeys(
            list(self.offensive_factors.keys()) +
            list(self.defensive_tickers.keys()) +
            [self.trigger_asset] +
            list(self.core_candidates.keys())
        ))
        df, missing = download_yahoo_data(tickers, as_of_date=as_of_date, history_days=1500)
        if missing:
            for t, err in missing:
                print(f"[eur-rotation] missing {t}: {err}", file=sys.stderr)
            if len(missing) > 2:
                print(f"[eur-rotation] ALERT: {len(missing)} tickers failed to download", file=sys.stderr)
        return df

    def calc_raw_momentum(self, data, ticker, as_of_date, lookback_months):
        if ticker not in data.columns:
            return None, None
        s = data[ticker].dropna()
        s = s[s.index <= as_of_date]
        lb_days = lookback_months * 30
        min_days = int(lookback_months * 21) + 30
        if len(s) < min_days:
            return None, None
        cur_p = s.iloc[-1]
        cur_d = s.index[-1]
        target = cur_d - timedelta(days=lb_days)
        sb = s[s.index <= target]
        if len(sb) == 0:
            return None, None
        p_lb = sb.iloc[-1]
        mom = (cur_p / p_lb - 1.0) * 100.0
        return mom, {'current_price': cur_p, 'current_date': cur_d,
                     'lookback_price': p_lb, 'lookback_date': sb.index[-1]}

    def calc_tc_momentum(self, data, ticker, as_of_date, lookback_months):
        tc_mom, info = _shared_calc_tc_momentum(data, ticker, as_of_date, tc_trend_window=self.tc_trend_window)
        if tc_mom is None:
            return None, None
        raw_mom, _ = self.calc_raw_momentum(data, ticker, as_of_date, lookback_months)
        info['raw_momentum'] = raw_mom
        return tc_mom, info

    def compute_monthly_metrics(self, series, as_of_date, months=12):
        s = series.dropna()
        s = s[s.index <= as_of_date]
        if len(s) < months * 21:
            return None
        latest_price = s.iloc[-1]
        target_date = as_of_date - timedelta(days=365)
        sb = s[s.index <= target_date]
        if len(sb) == 0:
            return None
        price_12m_ago = sb.iloc[-1]
        total_return_12m = float(latest_price / price_12m_ago - 1.0)
        last_year = s[s.index >= (as_of_date - timedelta(days=365))]
        if len(last_year) < 100:
            return None
        dd_daily = last_year / last_year.cummax() - 1.0
        max_dd = float(abs(dd_daily.min()))
        calmar = (total_return_12m / max_dd) if max_dd > 0 else None
        dd_pct = dd_daily * 100.0
        ulcer_index = float(np.sqrt(np.mean(np.square(dd_pct))))
        upi = (total_return_12m * 100.0 / ulcer_index) if ulcer_index > 0 else None
        return {
            'ann_return': total_return_12m, 'max_drawdown': max_dd,
            'calmar': None if calmar is None else float(calmar),
            'ulcer_index': ulcer_index, 'upi': upi,
        }

    def compute_tc_metrics(self, data, ticker, as_of_date, months=12):
        if ticker not in data.columns:
            return None
        s = data[ticker].dropna()
        s = s[s.index <= as_of_date]
        if len(s) < months * 21:
            return None
        tc_mom, _ = self.calc_tc_momentum(data, ticker, as_of_date, months)
        if tc_mom is None:
            return None
        tc_return_decimal = tc_mom / 100.0
        last_year = s[s.index >= (as_of_date - timedelta(days=365))]
        if len(last_year) < 100:
            return None
        dd_daily = last_year / last_year.cummax() - 1.0
        max_dd = float(abs(dd_daily.min()))
        calmar = (tc_return_decimal / max_dd) if max_dd > 0 else None
        dd_pct = dd_daily * 100.0
        ulcer_index = float(np.sqrt(np.mean(np.square(dd_pct))))
        upi = (tc_mom / ulcer_index) if ulcer_index > 0 else None
        return {
            'ann_return': tc_return_decimal, 'max_drawdown': max_dd,
            'calmar': None if calmar is None else float(calmar),
            'ulcer_index': ulcer_index, 'upi': upi,
        }

    def build_historical_spreads(self, data, as_of_date):
        if self.historical_signed_spreads:
            return
        dates = data.index.to_series()
        monthly = dates.groupby([dates.dt.year, dates.dt.month]).last()
        monthly_dates = sorted([pd.Timestamp(d).to_pydatetime() for d in monthly.values])
        for date in monthly_dates:
            if date >= as_of_date:
                continue
            trig_tc, _ = self.calc_tc_momentum(data, self.trigger_asset, date, self.offensive_lookback)
            trig_raw, _ = self.calc_raw_momentum(data, self.trigger_asset, date, self.offensive_lookback)
            if trig_tc is not None and trig_raw is not None:
                self.historical_signed_spreads.append((date, trig_tc - trig_raw))

    def get_signed_spread_percentile(self, current_signed_spread, as_of_date):
        historical = [s for d, s in self.historical_signed_spreads if d < as_of_date]
        if len(historical) < 12:
            return 0.5
        below = sum(1 for s in historical if s <= current_signed_spread)
        return below / len(historical)

    def get_offensive_threshold(self, raw_momentum):
        if raw_momentum > 15:
            return 0.30
        elif raw_momentum > 5:
            return 0.20
        elif raw_momentum > -5:
            return 0.15
        else:
            return 0.05

    def calc_dynamic_core(self, data, as_of_date):
        vwce, eunl = 'VWCE.DE', 'EUNL.DE'
        vw_tc, vw_info = self.calc_tc_momentum(data, vwce, as_of_date, self.offensive_lookback)
        eu_tc, eu_info = self.calc_tc_momentum(data, eunl, as_of_date, self.offensive_lookback)
        leading = vwce if (vw_tc is not None and eu_tc is not None and vw_tc >= eu_tc) else (vwce if vw_tc is not None else eunl)
        info = {
            'vwce_tc': vw_tc, 'eunl_tc': eu_tc,
            'vwce_info': vw_info, 'eunl_info': eu_info,
            'spread': None, 'spread_std': None,
            'threshold': self.core_switch_threshold, 'z_score': None,
            'signal': 'neutral', 'selected_core': leading, 'leading_core': leading,
            'months_of_data': 0, 'reason': 'insufficient data'
        }
        if vw_tc is None or eu_tc is None:
            info['reason'] = f'insufficient data → using leading core ({leading})'
            return leading, info
        cur_spread = vw_tc - eu_tc
        info['spread'] = cur_spread
        spreads = []
        for m in range(self.core_spread_window):
            d = as_of_date - timedelta(days=30 * m)
            hist = data[data.index <= d]
            vhm, _ = self.calc_tc_momentum(hist, vwce, d, self.offensive_lookback)
            ehm, _ = self.calc_tc_momentum(hist, eunl, d, self.offensive_lookback)
            if vhm is not None and ehm is not None:
                spreads.append(vhm - ehm)
        info['months_of_data'] = len(spreads)
        if len(spreads) < 2:
            info['reason'] = f'only {len(spreads)}m spread data → using leading core ({leading})'
            return leading, info
        arr = np.array(spreads)
        q1, q3 = np.percentile(arr, 25), np.percentile(arr, 75)
        iqr = q3 - q1
        lb, ub = q1 - 1.5 * iqr, q3 + 1.5 * iqr
        filtered = arr[(arr >= lb) & (arr <= ub)]
        if len(filtered) < 2:
            info['reason'] = f'only {len(filtered)}m after filter → using leading core ({leading})'
            return leading, info
        std = float(np.std(filtered))
        info['spread_std'] = std
        if std == 0:
            info['reason'] = f'zero spread variance → using leading core ({leading})'
            return leading, info
        z = cur_spread / std
        info['z_score'] = z
        thr = self.core_switch_threshold
        if z > thr:
            info['signal'] = 'vwce'; info['selected_core'] = vwce
            info['reason'] = f'z-score {z:+.2f} > +{thr}σ → VWCE'
        elif z < -thr:
            info['signal'] = 'eunl'; info['selected_core'] = eunl
            info['reason'] = f'z-score {z:+.2f} < -{thr}σ → EUNL'
        else:
            info['signal'] = 'neutral'; info['selected_core'] = leading
            info['reason'] = f'z-score {z:+.2f} within ±{thr}σ → use leading ({leading})'
        return info['selected_core'], info

    def calculate_allocation(self, data, as_of_date=None):
        if as_of_date is None:
            as_of_date = datetime.now()
        data = data[data.index <= as_of_date]
        results = {'date': as_of_date.strftime('%Y-%m-%d'), 'mode': None}

        if self.use_spread_reversion_overlay:
            self.build_historical_spreads(data, as_of_date)

        trig_tc, trig_info = self.calc_tc_momentum(data, self.trigger_asset, as_of_date, self.offensive_lookback)
        trig_raw, _ = self.calc_raw_momentum(data, self.trigger_asset, as_of_date, self.offensive_lookback)
        if trig_tc is None:
            raise Exception(f"Could not calculate trigger momentum for {self.trigger_asset}.")

        results['trigger_tc_momentum'] = trig_tc
        results['trigger_raw_momentum'] = trig_raw
        results['trigger_tc_info'] = trig_info

        cash_tc, cash_info = self.calc_tc_momentum(data, self.cash_asset, as_of_date, self.offensive_lookback)
        cash_raw, _ = self.calc_raw_momentum(data, self.cash_asset, as_of_date, self.offensive_lookback)
        if cash_raw is None:
            cash_raw = 0.0
        if cash_tc is None:
            cash_tc = 0.0
        cash_floor = max(0.0, cash_tc)
        raw_cash_floor = max(0.0, cash_raw)
        results['cash_tc_momentum'] = cash_tc
        results['cash_raw_momentum'] = cash_raw
        results['cash_floor'] = cash_floor
        results['raw_cash_floor'] = raw_cash_floor
        results['cash_tc_info'] = cash_info if cash_info else {'tc_ratio': None}

        def_scores, def_metrics, def_tc_info = {}, {}, {}
        for t in self.defensive_tickers.keys():
            if t == self.cash_asset:
                continue
            m = self.compute_monthly_metrics(data[t], as_of_date, months=12)
            if not m:
                continue
            def_metrics[t] = m
            tc_mom, tc_info = self.calc_tc_momentum(data, t, as_of_date, self.defensive_lookback)
            def_tc_info[t] = tc_info if tc_info else {'tc_ratio': None, 'raw_momentum': None}
            def_tc_info[t]['tc_momentum'] = tc_mom
            score = m.get('upi')
            if score is None:
                continue
            def_scores[t] = score

        eligible_def = {t: def_scores[t] for t in def_scores
                        if (def_tc_info.get(t, {}).get('tc_momentum') or 0) > raw_cash_floor}
        if eligible_def:
            selected_def = [k for k, _ in sorted(eligible_def.items(), key=lambda x: x[1], reverse=True)[:self.n_defensive]]
            results['cash_only'] = False
        else:
            selected_def = [self.cash_asset]
            results['cash_only'] = True

        results['defensive_assets'] = selected_def
        results['defensive_scores'] = def_scores
        results['defensive_metrics'] = def_metrics
        results['defensive_tc_info'] = def_tc_info

        def_tc_all = {}
        for t in self.defensive_tickers.keys():
            tc_mom, _ = self.calc_tc_momentum(data, t, as_of_date, self.defensive_lookback)
            if tc_mom is not None:
                def_tc_all[t] = tc_mom
        if not def_tc_all:
            raise Exception("Could not calculate defensive reference.")

        sorted_def_all = sorted(def_tc_all.items(), key=lambda x: x[1], reverse=True)
        best_def_mom = sorted_def_all[0][1]
        second_def_mom = sorted_def_all[1][1] if len(sorted_def_all) > 1 else best_def_mom
        blended_def_mom = 0.5 * best_def_mom + 0.5 * second_def_mom
        results['best_defensive_tc'] = best_def_mom
        results['second_defensive_tc'] = second_def_mom
        results['blended_defensive_tc'] = blended_def_mom

        if trig_tc < cash_floor:
            mode = 'defensive'; reason = f"Trigger TC {trig_tc:+.2f}% < Cash floor {cash_floor:+.2f}%"
        elif trig_tc > blended_def_mom:
            mode = 'offensive'; reason = f"Trigger TC {trig_tc:+.2f}% > Blended defensive TC {blended_def_mom:+.2f}%"
        else:
            mode = 'intermediate'; reason = f"Cash floor {cash_floor:+.2f}% ≤ Trigger TC {trig_tc:+.2f}% ≤ Blended defensive TC {blended_def_mom:+.2f}%"

        top2_fail_floor = (best_def_mom <= cash_floor) and (second_def_mom <= cash_floor)
        if top2_fail_floor:
            mode = 'defensive'; reason = "Forced Defensive: top 2 defensives TC ≤ cash floor"

        results['mode'] = mode
        results['mode_reason'] = reason
        results['top2_defensive_fail_floor'] = top2_fail_floor

        regime_tilt = 0.0
        signed_spread = (trig_tc - trig_raw) if trig_raw is not None else 0.0
        results['trigger_signed_spread'] = signed_spread

        if self.use_spread_reversion_overlay and trig_raw is not None:
            spread_percentile = self.get_signed_spread_percentile(signed_spread, as_of_date)
            results['spread_percentile'] = spread_percentile
            offensive_threshold = self.get_offensive_threshold(trig_raw)
            results['offensive_threshold'] = offensive_threshold
            if spread_percentile <= offensive_threshold:
                regime_tilt = self.regime_tilt_amount
                results['tilt_reason'] = f"Offensive: pctl {spread_percentile*100:.0f}% ≤ {offensive_threshold*100:.0f}%"
            elif spread_percentile >= 0.85 and trig_raw < 0:
                regime_tilt = -self.regime_tilt_amount
                results['tilt_reason'] = f"Defensive: pctl {spread_percentile*100:.0f}% ≥ 85% & mom < 0"
            self.historical_signed_spreads.append((as_of_date, signed_spread))

        results['regime_tilt'] = regime_tilt

        off_scores, off_metrics, off_tc_info = {}, {}, {}
        for t in self.offensive_factors.keys():
            met = self.compute_tc_metrics(data, t, as_of_date, months=12)
            if not met:
                continue
            off_metrics[t] = met
            tc_mom, tc_info = self.calc_tc_momentum(data, t, as_of_date, self.offensive_lookback)
            off_tc_info[t] = tc_info if tc_info else {'tc_ratio': None, 'raw_momentum': None}
            off_tc_info[t]['tc_momentum'] = tc_mom
            base_score = met.get('calmar') if mode == 'offensive' else met.get('upi')
            if base_score is None:
                continue
            off_scores[t] = base_score

        if not off_scores:
            raise Exception("Could not compute factor scores.")

        best_factor = max(off_scores, key=off_scores.get)
        results['best_factor'] = best_factor
        results['best_factor_score'] = off_scores[best_factor]
        results['offensive_scores'] = off_scores
        results['offensive_metrics'] = off_metrics
        results['offensive_tc_info'] = off_tc_info

        selected_core, core_info = self.calc_dynamic_core(data, as_of_date)
        results['dynamic_core'] = selected_core
        results['core_info'] = core_info

        core_tc = core_info.get('vwce_tc') if selected_core == 'VWCE.DE' else core_info.get('eunl_tc')
        if core_tc is None:
            core_tc = trig_tc
        factor_tc = off_tc_info.get(best_factor, {}).get('tc_momentum') or 0.0

        results['offensive_core'] = selected_core
        results['offensive_core_weight'] = self.core_weight
        results['offensive_factor'] = best_factor
        results['offensive_factor_weight'] = 1.0 - self.core_weight
        results['offensive_tc_momentum'] = self.core_weight * core_tc + (1.0 - self.core_weight) * factor_tc

        base_off, base_def = self.regime_splits[mode]
        results['base_offensive_allocation'] = base_off
        results['base_defensive_allocation'] = base_def
        adjusted_off = min(0.80, max(0.20, base_off + regime_tilt))
        adjusted_def = 1.0 - adjusted_off
        results['offensive_allocation'] = adjusted_off
        results['defensive_allocation'] = adjusted_def

        return results

    def format_output(self, results):
        out = []

        def w(s=''):
            out.append(s)

        mode = results['mode']
        mode_emoji = {'offensive': '✅', 'intermediate': '⚡', 'defensive': '🛡️'}[mode]
        base_off = int(results['base_offensive_allocation'] * 100)
        base_def = int(results['base_defensive_allocation'] * 100)

        w(f"*EUR TC Hybrid Factor Rotation*")
        w(f"Date: {results['date']}")
        w(f"Regime: {mode_emoji} *{mode.upper()}* ({base_off}/{base_def})")

        regime_tilt = results.get('regime_tilt', 0)
        spread_pctl = results.get('spread_percentile')
        off_thresh = results.get('offensive_threshold')

        if regime_tilt != 0:
            tilt_pct = int(regime_tilt * 100)
            final_off = int(results['offensive_allocation'] * 100)
            final_def = int(results['defensive_allocation'] * 100)
            tilt_dir = "📈 +offensive" if regime_tilt > 0 else "📉 +defensive"
            tilt_reason = results.get('tilt_reason', '')
            w(f"Spread Reversion: {tilt_dir} ({tilt_pct:+d}%) → {final_off}/{final_def}")
            if tilt_reason:
                w(f"_{tilt_reason}_")
        elif spread_pctl is not None:
            pctl_str = f"{spread_pctl*100:.0f}%"
            thresh_str = f"≤{off_thresh*100:.0f}%" if off_thresh else ""
            trig_raw = results.get('trigger_raw_momentum', 0)
            def_condition = "≥85% & mom<0" if trig_raw >= 0 else "≥85%"
            w(f"Spread Reversion: — (pctl {pctl_str}, off {thresh_str}, def {def_condition})")

        w()

        # Allocation
        w("*Recommended Allocation*")
        off_alloc = results['offensive_allocation']
        def_alloc = results['defensive_allocation']
        selected_core = results.get('dynamic_core', self.default_core)
        core_name = self.core_candidates.get(selected_core, selected_core)
        best_factor = results['best_factor']
        best_factor_name = self.offensive_factors[best_factor]

        core_w_pct = int(off_alloc * self.core_weight * 100)
        factor_w_pct = int(off_alloc * (1 - self.core_weight) * 100)

        core_info = results.get('core_info', {})
        core_signal = core_info.get('signal', 'neutral')
        if core_signal == 'neutral':
            leading = core_info.get('leading_core', selected_core)
            leading_name = self.core_candidates.get(leading, leading)
            w(f"• {leading} ({leading_name}) _or keep prev_ | Core | {core_w_pct}%")
        else:
            w(f"• {selected_core} ({core_name}) | Core | {core_w_pct}%")

        w(f"• {best_factor} ({best_factor_name}) | Factor | {factor_w_pct}%")

        if results.get('cash_only'):
            w(f"• {self.cash_asset} (Euro Cash) | Defensive | {int(def_alloc * 100)}%")
        else:
            n_def = len(results['defensive_assets'])
            for t in results['defensive_assets']:
                name = self.defensive_tickers[t]
                weight = int(def_alloc * 100 / n_def)
                w(f"• {t} ({name}) | Defensive | {weight}%")

        w(f"\nSplit: {int(off_alloc * 100)}% Offensive / {int(def_alloc * 100)}% Defensive")
        w()
        w("—")
        w()

        # A: Regime
        w("*A. Regime (TC Momentum)*")
        trig_tc = results['trigger_tc_momentum']
        trig_raw = results.get('trigger_raw_momentum', 0)
        trig_info = results.get('trigger_tc_info', {})
        def_ref = results['blended_defensive_tc']
        cash_floor = results.get('cash_floor', 0.0)
        cash_tc = results.get('cash_tc_momentum', 0.0)
        cash_raw = results.get('cash_raw_momentum', 0.0)
        cash_tc_info = results.get('cash_tc_info', {})

        trig_tc_ratio = trig_info.get('tc_ratio', 0) * 100 if trig_info.get('tc_ratio') else 0
        w(f"Trigger (VWCE): TC {trig_tc:+.2f}% | Raw {trig_raw:+.2f}% | Accel {trig_tc_ratio:.0f}%")

        def_tc_info = results.get('defensive_tc_info', {})
        sorted_def_tc = sorted(def_tc_info.items(), key=lambda x: x[1].get('tc_momentum') or -999, reverse=True)
        if len(sorted_def_tc) >= 2:
            best_ticker, best_info = sorted_def_tc[0]
            second_ticker, second_info = sorted_def_tc[1]
            best_raw = best_info.get('raw_momentum') or 0
            second_raw = second_info.get('raw_momentum') or 0
            blended_raw = 0.5 * best_raw + 0.5 * second_raw
            best_tc_ratio = best_info.get('tc_ratio') or 0
            second_tc_ratio = second_info.get('tc_ratio') or 0
            blended_tc_ratio = 0.5 * best_tc_ratio + 0.5 * second_tc_ratio
            w(f"Blended Def: TC {def_ref:+.2f}% | Raw {blended_raw:+.2f}% | Accel {blended_tc_ratio*100:.0f}%")
        else:
            w(f"Blended Def: TC {def_ref:+.2f}%")

        cash_tc_ratio = cash_tc_info.get('tc_ratio', 0) * 100 if cash_tc_info.get('tc_ratio') else 0
        w(f"Cash (PJEU): TC {cash_tc:+.2f}% | Raw {cash_raw:+.2f}% | Accel {cash_tc_ratio:.0f}%")
        w()

        mr = results.get('mode_reason')
        if mr:
            w(f"→ {mr} = *{mode.upper()}*")
        w()

        # A2: Dynamic core
        w("*A2. Dynamic Core*")
        z_score = core_info.get('z_score')
        vwce_tc = core_info.get('vwce_tc')
        eunl_tc = core_info.get('eunl_tc')
        vwce_info = core_info.get('vwce_info') or {}
        eunl_info = core_info.get('eunl_info') or {}

        if vwce_tc is not None:
            vwce_raw = vwce_info.get('raw_momentum', 0)
            vwce_ratio = vwce_info.get('tc_ratio', 0) * 100
            vwce_score_str = f"{z_score:+.2f}σ" if z_score is not None else "—"
            sel = " 🏆" if selected_core == 'VWCE.DE' else ""
            w(f"VWCE{sel}: {vwce_score_str} | TC {vwce_tc:+.2f}% | Raw {vwce_raw:+.2f}%")
        if eunl_tc is not None:
            eunl_raw = eunl_info.get('raw_momentum', 0)
            eunl_score_str = f"{-z_score:+.2f}σ" if z_score is not None else "—"
            sel = " 🏆" if selected_core == 'EUNL.DE' else ""
            w(f"EUNL{sel}: {eunl_score_str} | TC {eunl_tc:+.2f}% | Raw {eunl_raw:+.2f}%")

        reason = core_info.get('reason', '')
        if reason:
            w(f"_{reason}_")
        w()

        # B: Factor ranking
        score_type = "TC-Calmar" if mode == 'offensive' else "TC-UPI"
        w(f"*B. Factors ({score_type})*")
        off_scores = results['offensive_scores']
        off_tc_info = results.get('offensive_tc_info', {})
        ordered = sorted(off_scores.items(), key=lambda x: x[1], reverse=True)
        for t, sc in ordered:
            name = self.offensive_factors[t]
            winner = " 🏆" if t == results['best_factor'] else ""
            info = off_tc_info.get(t, {})
            tc_mom = info.get('tc_momentum')
            tc_ratio = info.get('tc_ratio', 0) * 100 if info.get('tc_ratio') else 0
            tc_str = f"{tc_mom:+.1f}%" if tc_mom else "—"
            w(f"• {name}{winner} | {sc:.2f} | TC {tc_str} | Accel {tc_ratio:.0f}%")
        w()

        # C: Defensive ranking
        w("*C. Defensives (UPI)*")
        def_scores = results['defensive_scores']
        ordered_d = sorted(def_scores.items(), key=lambda x: x[1], reverse=True)
        selected_def = results.get('defensive_assets', [])
        for t, sc in ordered_d:
            name = self.defensive_tickers[t]
            winner = " 🏆" if t in selected_def else ""
            info = def_tc_info.get(t, {})
            tc_mom = info.get('tc_momentum')
            tc_str = f"{tc_mom:+.1f}%" if tc_mom else "—"
            w(f"• {name}{winner} | {sc:.2f} | TC {tc_str}")

        raw_cash_floor = results.get('raw_cash_floor', 0)
        w(f"Hurdle: {raw_cash_floor:+.2f}% (raw cash)")
        if results.get('cash_only'):
            w("→ No assets beat hurdle, using cash")

        return '\n'.join(out)

    def run(self, as_of_date=None):
        data = self.download_data(as_of_date=as_of_date)
        results = self.calculate_allocation(data, as_of_date=as_of_date)
        output = self.format_output(results)
        print(output)


if __name__ == '__main__':
    bot = EURTCHybridRotation()
    as_of = None
    if len(sys.argv) > 1:
        as_of = bot.parse_query_date(' '.join(sys.argv[1:]))
    bot.run(as_of_date=as_of)
