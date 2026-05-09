/**
 * Audit logger for the admin-host daemon. Append-only JSONL at
 * data/admin-audit.log, rotated weekly so a year of admin activity is
 * still inspectable but a single file doesn't grow unbounded.
 */
import fs from 'node:fs';
import path from 'node:path';

import { DATA_DIR } from '../../config.js';

export interface AuditEntry {
  ts: string;
  agent_group_id: string;
  op: string;
  args_summary: string;
  approval: 'auto' | 'approved' | 'rejected' | 'failed';
  approver: string | null;
  result: 'ok' | 'error';
  error?: string;
  duration_ms: number;
}

export interface AuditOptions {
  dataDir?: string;
}

const LOG_BASENAME = 'admin-audit.log';

function isoWeek(d: Date): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

export function appendAudit(entry: AuditEntry, opts: AuditOptions = {}): void {
  const dir = opts.dataDir ?? DATA_DIR;
  const logPath = path.join(dir, LOG_BASENAME);

  if (fs.existsSync(logPath)) {
    try {
      const fd = fs.openSync(logPath, 'r');
      const buf = Buffer.alloc(1024);
      const bytes = fs.readSync(fd, buf, 0, 1024, 0);
      fs.closeSync(fd);
      const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0];
      if (firstLine) {
        const firstEntry = JSON.parse(firstLine) as AuditEntry;
        const firstWeek = isoWeek(new Date(firstEntry.ts));
        const thisWeek = isoWeek(new Date(entry.ts));
        if (firstWeek !== thisWeek) {
          fs.renameSync(logPath, `${logPath}.${firstWeek}`);
        }
      }
    } catch {
      // If we can't parse the existing log, leave it alone.
    }
  }

  fs.appendFileSync(logPath, JSON.stringify(entry) + '\n');
}
