/**
 * Tests for the quiet-hours scheduling guard.
 *
 * Container test — uses bun:test (vitest can't load bun:sqlite, etc.).
 */
import { describe, expect, test } from 'bun:test';

import {
  applyQuietHours,
  isInQuietWindow,
  validateQuietHours,
  type QuietHours,
} from './quiet-hours';

const LU = 'Europe/Luxembourg';

// ── isInQuietWindow ─────────────────────────────────────────────────────

describe('isInQuietWindow', () => {
  test('non-wrap window: hour inside is quiet', () => {
    expect(isInQuietWindow(13, 12, 14)).toBe(true);
  });

  test('non-wrap window: hour at end is NOT quiet (end is exclusive)', () => {
    expect(isInQuietWindow(14, 12, 14)).toBe(false);
  });

  test('non-wrap window: hour before start is NOT quiet', () => {
    expect(isInQuietWindow(11, 12, 14)).toBe(false);
  });

  test('wrap window 22→8: late evening hour is quiet', () => {
    expect(isInQuietWindow(23, 22, 8)).toBe(true);
  });

  test('wrap window 22→8: early-morning hour is quiet', () => {
    expect(isInQuietWindow(3, 22, 8)).toBe(true);
  });

  test('wrap window 22→8: hour at end is NOT quiet', () => {
    expect(isInQuietWindow(8, 22, 8)).toBe(false);
  });

  test('wrap window 22→8: noon is NOT quiet', () => {
    expect(isInQuietWindow(12, 22, 8)).toBe(false);
  });

  test('wrap window 22→8: exactly start is quiet', () => {
    expect(isInQuietWindow(22, 22, 8)).toBe(true);
  });
});

// ── validateQuietHours ──────────────────────────────────────────────────

describe('validateQuietHours', () => {
  test('valid input passes', () => {
    expect(validateQuietHours({ start: 22, end: 8, tz: LU, policy: 'defer' })).toEqual({
      start: 22,
      end: 8,
      tz: LU,
      policy: 'defer',
    });
  });

  test('defaults policy to defer when omitted', () => {
    const r = validateQuietHours({ start: 22, end: 8, tz: LU });
    expect(r?.policy).toBe('defer');
  });

  test('rejects invalid hours', () => {
    expect(validateQuietHours({ start: 24, end: 8, tz: LU })).toBeNull();
    expect(validateQuietHours({ start: -1, end: 8, tz: LU })).toBeNull();
    expect(validateQuietHours({ start: 22, end: 99, tz: LU })).toBeNull();
  });

  test('rejects equal start/end (empty window)', () => {
    expect(validateQuietHours({ start: 8, end: 8, tz: LU })).toBeNull();
  });

  test('rejects missing tz', () => {
    expect(validateQuietHours({ start: 22, end: 8 })).toBeNull();
  });

  test('rejects unsupported policy', () => {
    expect(validateQuietHours({ start: 22, end: 8, tz: LU, policy: 'cancel' })).toBeNull();
  });

  test('rejects non-object', () => {
    expect(validateQuietHours(null)).toBeNull();
    expect(validateQuietHours('string')).toBeNull();
    expect(validateQuietHours(42)).toBeNull();
  });
});

// ── applyQuietHours ─────────────────────────────────────────────────────

describe('applyQuietHours', () => {
  const QH: QuietHours = { start: 22, end: 8, tz: LU, policy: 'defer' };

  test('passes through when quietHours is null', () => {
    const t = new Date('2026-04-15T22:00:00Z');
    const r = applyQuietHours(t, null);
    expect(r.shifted).toBe(false);
    expect(r.processAfter).toEqual(t);
  });

  test('passes through when time is outside the window', () => {
    // 12:00 UTC = 14:00 LU summer / 13:00 winter — both outside 22-8 quiet
    const t = new Date('2026-04-15T12:00:00Z');
    const r = applyQuietHours(t, QH);
    expect(r.shifted).toBe(false);
  });

  test('defers a late-evening time to next-morning end-of-window', () => {
    // 23:00 LU on 2026-04-15 (summer time, UTC+2) = 21:00 UTC
    const t = new Date('2026-04-15T21:00:00Z');
    const r = applyQuietHours(t, QH);
    expect(r.shifted).toBe(true);
    // End of quiet window = 08:00 LU on next day = 06:00 UTC (summer time)
    expect(r.processAfter.toISOString()).toBe('2026-04-16T06:00:00.000Z');
    expect(r.reason).toContain('deferred');
  });

  test('defers an early-morning time to same-day end-of-window', () => {
    // 03:00 LU on 2026-04-15 = 01:00 UTC (summer)
    const t = new Date('2026-04-15T01:00:00Z');
    const r = applyQuietHours(t, QH);
    expect(r.shifted).toBe(true);
    // End of quiet window = 08:00 LU same day = 06:00 UTC
    expect(r.processAfter.toISOString()).toBe('2026-04-15T06:00:00.000Z');
  });

  test('passes through exactly at window end (inclusive)', () => {
    // 08:00 LU on 2026-04-15 = 06:00 UTC (summer)
    const t = new Date('2026-04-15T06:00:00Z');
    const r = applyQuietHours(t, QH);
    expect(r.shifted).toBe(false);
  });

  test('handles non-wrap window (lunch quiet 12-14)', () => {
    const lunch: QuietHours = { start: 12, end: 14, tz: LU, policy: 'defer' };
    // 12:30 LU on 2026-04-15 = 10:30 UTC
    const t = new Date('2026-04-15T10:30:00Z');
    const r = applyQuietHours(t, lunch);
    expect(r.shifted).toBe(true);
    // End = 14:00 LU = 12:00 UTC same day
    expect(r.processAfter.toISOString()).toBe('2026-04-15T12:00:00.000Z');
  });

  test('non-wrap: 11am passes through (before quiet)', () => {
    const lunch: QuietHours = { start: 12, end: 14, tz: LU, policy: 'defer' };
    const t = new Date('2026-04-15T09:00:00Z'); // 11:00 LU
    const r = applyQuietHours(t, lunch);
    expect(r.shifted).toBe(false);
  });

  test('reason string mentions hour, tz, and shifted target', () => {
    const t = new Date('2026-04-15T21:00:00Z');
    const r = applyQuietHours(t, QH);
    expect(r.reason).toContain('hour=23');
    expect(r.reason).toContain(LU);
    expect(r.reason).toContain('22:00→8:00');
  });
});
