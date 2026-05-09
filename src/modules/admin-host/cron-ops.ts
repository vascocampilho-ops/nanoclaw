/**
 * Cron operations: read the user crontab, compute diffs, write replacements.
 * Approval and audit live in the daemon — these functions are pure shell
 * wrappers, so they're easy to unit-test by mocking node:child_process.
 */
import { execFileSync, spawnSync } from 'node:child_process';

const TRADING_CRON_PATTERNS = [/run-eur-rotation\.sh/, /run-pension-allocation\.sh/];

export function readCron(): string {
  try {
    const out = execFileSync('crontab', ['-l'], { encoding: 'buffer' });
    return out.toString('utf8');
  } catch (err) {
    // `crontab -l` exits 1 when the user has no crontab. Treat that as empty.
    const e = err as { status?: number };
    if (e.status === 1) return '';
    throw err;
  }
}

export function writeCron(content: string): void {
  const r = spawnSync('crontab', ['-'], { input: content, encoding: 'buffer' });
  if (r.status !== 0) {
    const stderr = r.stderr ? r.stderr.toString('utf8') : 'unknown error';
    throw new Error(`crontab - failed: ${stderr.trim()}`);
  }
}

export function computeDiff(before: string, after: string): string {
  // Minimal unified diff. We do not pull in a diff library — it's one
  // dependency for one feature. Three-line context, one hunk per change run.
  const a = before.split('\n');
  const b = after.split('\n');
  const out: string[] = [`--- before`, `+++ after`];
  // LCS-based diff would be more elegant; this naive impl is fine for crontabs
  // (a few dozen lines max). We diff line-by-line and emit add/remove markers.
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    // Look ahead for the next match within a small window
    const window = 10;
    let matched = false;
    for (let k = 1; k <= window && (j + k < b.length || i + k < a.length); k++) {
      if (b[j + k] === a[i]) {
        for (let m = 0; m < k; m++) out.push(`+${b[j + m]}`);
        j += k;
        matched = true;
        break;
      }
      if (a[i + k] === b[j]) {
        for (let m = 0; m < k; m++) out.push(`-${a[i + m]}`);
        i += k;
        matched = true;
        break;
      }
    }
    if (!matched) {
      if (i < a.length) out.push(`-${a[i++]}`);
      if (j < b.length) out.push(`+${b[j++]}`);
    }
  }
  return out.join('\n');
}

export function hasTradingCronChange(before: string, after: string): boolean {
  const beforeLines = new Set(before.split('\n'));
  const afterLines = new Set(after.split('\n'));
  for (const pat of TRADING_CRON_PATTERNS) {
    const beforeHas = [...beforeLines].some((l) => pat.test(l));
    const afterHas = [...afterLines].some((l) => pat.test(l));
    if (beforeHas !== afterHas) return true;
    // Also flag if the matching line text changed
    const beforeMatch = [...beforeLines].find((l) => pat.test(l));
    const afterMatch = [...afterLines].find((l) => pat.test(l));
    if (beforeMatch !== afterMatch) return true;
  }
  return false;
}
