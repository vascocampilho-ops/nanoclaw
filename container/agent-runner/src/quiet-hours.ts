/**
 * Quiet-hours scheduling guard (GBrain Minions Phase 2 — v1).
 *
 * `applyQuietHours(processAfter, quietHours)` shifts a UTC timestamp
 * out of a configured quiet window per the chosen policy. Today the
 * only supported policy is `'defer'` — push to the end of quiet hours.
 *
 * Designed to run container-side at schedule time. For one-shot tasks
 * this is sufficient: the agent picks "9pm" → quiet hours kicks in →
 * the actual processAfter becomes "8am next day". For recurring tasks
 * the cron expression itself fires inside quiet hours unchanged; full
 * recurrence-aware deferral lives on the host sweep and is deferred
 * to v2 (would need a session DB schema column).
 *
 * Quiet windows can wrap midnight (e.g. start=22, end=8 → quiet from
 * 10pm through 8am). End is exclusive — exactly at `end:00` is
 * already-quiet-over, no shift.
 *
 * Pure module, no I/O, no MCP coupling. Importable from tests.
 */
import { resolveTimezone } from './timezone.js';

export type QuietHoursPolicy = 'defer';

export interface QuietHours {
  /** Hour-of-day (0..23) when the quiet window opens, inclusive. */
  start: number;
  /** Hour-of-day (0..23) when the quiet window closes, exclusive. */
  end: number;
  /** IANA timezone the start/end hours are interpreted in. */
  tz: string;
  /** What to do when a scheduled time lands in the window. */
  policy: QuietHoursPolicy;
}

export interface QuietHoursResult {
  /** Possibly-shifted UTC instant. */
  processAfter: Date;
  /** Did we shift the original time? */
  shifted: boolean;
  /** Why (for logs / agent messages). Empty when shifted=false. */
  reason: string;
}

/** Validate a partial input — accept it as a complete QuietHours. */
export function validateQuietHours(raw: unknown): QuietHours | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const start = Number(r.start);
  const end = Number(r.end);
  const tz = typeof r.tz === 'string' && r.tz ? r.tz : null;
  const policy = (typeof r.policy === 'string' ? r.policy : 'defer') as QuietHoursPolicy;
  if (!Number.isInteger(start) || start < 0 || start > 23) return null;
  if (!Number.isInteger(end) || end < 0 || end > 23) return null;
  if (start === end) return null; // empty window — useless
  if (!tz) return null;
  if (policy !== 'defer') return null;
  return { start, end, tz, policy };
}

/**
 * Get the wall-clock hour (0..23) of a UTC instant in the named zone.
 * Uses Intl — same approach as parseZonedToUtc.
 */
function hourInZone(utc: Date, tz: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveTimezone(tz),
    hour: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(utc);
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  return Number(h === '24' ? '00' : h) || 0;
}

/**
 * True when `hour` (0..23) is inside the quiet window. Handles
 * wrap-around (start > end → window crosses midnight).
 */
export function isInQuietWindow(hour: number, start: number, end: number): boolean {
  if (start < end) {
    // Non-wrap: e.g. start=13, end=15 → quiet 13:00..14:59
    return hour >= start && hour < end;
  }
  // Wrap: e.g. start=22, end=8 → quiet 22:00..23:59 + 00:00..07:59
  return hour >= start || hour < end;
}

/**
 * Compute the next instant when quiet hours end, starting from `from`.
 * Returns the UTC Date corresponding to `end:00` in `tz` on the same
 * (or next) day, whichever comes first after `from`.
 */
function nextEndOfQuietWindow(from: Date, qh: QuietHours): Date {
  const tz = resolveTimezone(qh.tz);
  // Render the from date in the zone to extract Y/M/D
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt
      .formatToParts(from)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value]),
  );
  const yyyy = parts.year;
  const mm = parts.month;
  const dd = parts.day;
  const hour = Number(parts.hour === '24' ? '00' : parts.hour);

  // For wrap-around (start > end), the end is on the *next* day relative to
  // the quiet window's opening — but for the deferral logic we want the
  // first time after `from` when the wall-clock hour equals `end`. If `hour`
  // is currently >= start (we're in the post-start half of the window),
  // end is on the next day. If `hour` is < end (we're in the pre-end half
  // of the window), end is today.
  let endDate = `${yyyy}-${mm}-${dd}`;
  if (qh.start > qh.end) {
    // Wrap window: end is on tomorrow if we're past start today
    if (hour >= qh.start) {
      // Bump to next day
      const next = new Date(`${yyyy}-${mm}-${dd}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const ny = String(next.getUTCFullYear());
      const nm = String(next.getUTCMonth() + 1).padStart(2, '0');
      const nd = String(next.getUTCDate()).padStart(2, '0');
      endDate = `${ny}-${nm}-${nd}`;
    }
    // else: hour < end → end is today, no bump needed
  }

  // Build a naive zoned timestamp for end:00 and convert to UTC. Inline
  // here rather than importing parseZonedToUtc to avoid a tight coupling
  // (and parseZonedToUtc lives in the timezone module which we already
  // import — but we only need `resolveTimezone` from it. Local impl keeps
  // the surface tiny.)
  const naive = `${endDate}T${String(qh.end).padStart(2, '0')}:00:00`;
  const asIfUtc = new Date(naive + 'Z');
  const probe = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const probeParts = Object.fromEntries(
    probe
      .formatToParts(asIfUtc)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, p.value]),
  );
  const probeHour = probeParts.hour === '24' ? '00' : probeParts.hour;
  const probeAsUtcMs = Date.UTC(
    Number(probeParts.year),
    Number(probeParts.month) - 1,
    Number(probeParts.day),
    Number(probeHour),
    Number(probeParts.minute),
    Number(probeParts.second),
  );
  const offsetMs = probeAsUtcMs - asIfUtc.getTime();
  return new Date(asIfUtc.getTime() - offsetMs);
}

/**
 * Apply quiet-hours policy to a scheduled time. Returns the (possibly
 * shifted) processAfter + a reason string for logs.
 *
 * If `quietHours` is null/undefined or invalid, the timestamp passes
 * through unchanged.
 */
export function applyQuietHours(
  processAfter: Date,
  quietHours: QuietHours | null | undefined,
): QuietHoursResult {
  if (!quietHours) {
    return { processAfter, shifted: false, reason: '' };
  }

  const hour = hourInZone(processAfter, quietHours.tz);
  if (!isInQuietWindow(hour, quietHours.start, quietHours.end)) {
    return { processAfter, shifted: false, reason: '' };
  }

  // policy is restricted to 'defer' by validateQuietHours; future policies
  // (e.g. 'cancel', 'wake') would branch here.
  const shifted = nextEndOfQuietWindow(processAfter, quietHours);
  const reason = `deferred from ${processAfter.toISOString()} (hour=${hour} in ${quietHours.tz}) to end of quiet window ${quietHours.start}:00→${quietHours.end}:00 → ${shifted.toISOString()}`;
  return { processAfter: shifted, shifted: true, reason };
}
