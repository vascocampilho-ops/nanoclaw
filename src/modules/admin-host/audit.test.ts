import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { appendAudit, type AuditEntry } from './audit.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-audit-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('appendAudit', () => {
  it('writes a JSON line to the audit file', () => {
    const entry: AuditEntry = {
      ts: '2026-05-01T14:32:11Z',
      agent_group_id: 'ag-735366556480',
      op: 'cron.read',
      args_summary: '',
      approval: 'auto',
      approver: null,
      result: 'ok',
      duration_ms: 12,
    };
    appendAudit(entry, { dataDir: tmpDir });
    const content = fs.readFileSync(path.join(tmpDir, 'admin-audit.log'), 'utf8');
    expect(content).toBe(JSON.stringify(entry) + '\n');
  });

  it('rotates the log when ISO week changes', () => {
    const entryW18: AuditEntry = {
      ts: '2026-04-27T10:00:00Z', // ISO week 2026-W18 (Mon 27 Apr – Sun 3 May)
      agent_group_id: 'a',
      op: 'cron.read',
      args_summary: '',
      approval: 'auto',
      approver: null,
      result: 'ok',
      duration_ms: 1,
    };
    const entryW19: AuditEntry = {
      ts: '2026-05-04T10:00:00Z', // ISO week 2026-W19 (Mon 4 May – Sun 10 May)
      agent_group_id: 'a',
      op: 'cron.read',
      args_summary: '',
      approval: 'auto',
      approver: null,
      result: 'ok',
      duration_ms: 1,
    };

    // First append: creates admin-audit.log with the W18 entry.
    appendAudit(entryW18, { dataDir: tmpDir });

    // Second append: appendAudit detects the week change and performs the rename itself.
    appendAudit(entryW19, { dataDir: tmpDir });

    const rotatedPath = path.join(tmpDir, 'admin-audit.log.2026-W18');
    const currentPath = path.join(tmpDir, 'admin-audit.log');

    // Rotated file must exist and contain only the W18 entry.
    expect(fs.existsSync(rotatedPath)).toBe(true);
    expect(fs.readFileSync(rotatedPath, 'utf8')).toBe(JSON.stringify(entryW18) + '\n');

    // Current log must exist and contain only the W19 entry.
    expect(fs.existsSync(currentPath)).toBe(true);
    expect(fs.readFileSync(currentPath, 'utf8')).toBe(JSON.stringify(entryW19) + '\n');
  });
});
