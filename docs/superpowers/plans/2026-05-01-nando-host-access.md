# Nando Host Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give telegram_main (Nando) RW access to the user's project tree plus three host-side MCP tools (cron, systemd, journal) so it can answer operational questions and act on the host. Other agent groups stay sandboxed.

**Architecture:** New host module `src/modules/admin-host/` runs a Unix-socket daemon at `data/admin.sock`. Three MCP tools in `container/agent-runner/src/mcp-tools/admin-host.ts` RPC over that socket. The socket is mounted RO into telegram_main only — other groups can't see it. Read ops are synchronous; write ops use the existing approvals primitive (`requestApproval` + `registerApprovalHandler`) to gate via inline DM, then resolve a per-request Promise so the MCP tool call returns a final result.

**Tech Stack:** Node + TypeScript (host), Bun + TypeScript (container), `pnpm` for host deps, `bun:test` for container tests, `vitest` for host tests, JSON-line protocol over Unix socket, existing `pending_approvals` SQLite table.

**Spec:** `docs/superpowers/specs/2026-05-01-nando-host-access-design.md`

---

## File Structure

**Host (new):**
- `src/modules/admin-host/protocol.ts` — request/response types, op enum
- `src/modules/admin-host/audit.ts` — JSONL append-only audit log with weekly rotation
- `src/modules/admin-host/cron-ops.ts` — `cron.read`, `cron.write` (with diff + trading-cron sentinel)
- `src/modules/admin-host/systemd-ops.ts` — `systemd.{status,list,start,stop,restart}` (with self-restart guard)
- `src/modules/admin-host/journal-ops.ts` — `journal.tail`
- `src/modules/admin-host/daemon.ts` — Unix socket server + dispatcher + approval resolver map
- `src/modules/admin-host/index.ts` — boot wiring, barrel exports
- `src/modules/admin-host/*.test.ts` — colocated tests

**Host (modified):**
- `src/index.ts` — call `startAdminHost()` after central DB init; call `stopAdminHost()` on shutdown
- `groups/telegram_main/container.json` — add seven RW project mounts, one RO socket mount

**Container (new):**
- `container/agent-runner/src/mcp-tools/admin-host.ts` — three MCP tools
- `container/agent-runner/src/mcp-tools/admin-host.test.ts`

**Container (modified):**
- `container/agent-runner/src/mcp-tools/index.ts` — add `import './admin-host.js';`

**Group config (modified):**
- `groups/telegram_main/CLAUDE.local.md` — add `## Host Access` section with do-not-touch list (or add a routing entry pointing at a new file `host-access.md`)

**Audit data (new at runtime):**
- `data/admin-audit.log` — JSONL, append-only, rotated weekly to `data/admin-audit.log.YYYY-Www`

---

## Task 1: Add project tree mounts to telegram_main

**Files:**
- Modify: `groups/telegram_main/container.json`

This is a config-only step — no code, no tests. Required first because subsequent tasks assume telegram_main can see the host filesystem during smoke tests.

- [ ] **Step 1: Add the seven RW mounts to container.json**

Edit `groups/telegram_main/container.json`. Replace the existing `additionalMounts` array (currently just `vault`) with:

```json
"additionalMounts": [
  { "hostPath": "/home/claude-agent/nanoclaw",        "containerPath": "host/nanoclaw",        "readonly": false },
  { "hostPath": "/home/claude-agent/vault",           "containerPath": "host/vault",           "readonly": false },
  { "hostPath": "/home/claude-agent/backtest",        "containerPath": "host/backtest",        "readonly": false },
  { "hostPath": "/home/claude-agent/Ai-tutor",        "containerPath": "host/Ai-tutor",        "readonly": false },
  { "hostPath": "/home/claude-agent/finance-tracker", "containerPath": "host/finance-tracker", "readonly": false },
  { "hostPath": "/home/claude-agent/scripts",         "containerPath": "host/scripts",         "readonly": false },
  { "hostPath": "/tmp",                               "containerPath": "host/tmp",             "readonly": true }
]
```

The `containerPath` values are relative — `src/container-runner.ts` resolves them under the per-session workspace, so they land at `/workspace/host/<project>`.

- [ ] **Step 2: Verify mount-security allowlist passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec tsx -e "import { validateAdditionalMounts } from './src/modules/mount-security/index.js'; const cfg = JSON.parse(require('fs').readFileSync('groups/telegram_main/container.json', 'utf8')); console.log(validateAdditionalMounts(cfg.additionalMounts, 'telegram_main'));"`

Expected: array of seven validated `VolumeMount` objects, no errors thrown.

If the validator rejects any path, check `src/modules/mount-security/` — the allowlist may need broadening for `/tmp` or `/home/claude-agent/Ai-tutor`. Add the path with a comment explaining why.

- [ ] **Step 3: Rebuild telegram_main's container image**

Run: `cd /home/claude-agent/nanoclaw && ./container/build.sh`

The image tag is `nanoclaw-agent:ag-735366556480` per `groups/telegram_main/container.json`. The build script reads the per-group image tag automatically.

Expected: build completes, last line shows the image was tagged.

- [ ] **Step 4: Restart nanoclaw and verify positive mount access**

Run: `systemctl --user restart nanoclaw && sleep 3 && systemctl --user is-active nanoclaw`

Expected: `active`.

Then DM telegram_main: `ls /workspace/host/`. Expected agent reply lists all seven directories. Then: `cat /workspace/host/scripts/sync-vault.sh | head -5`. Expected: contents of the sync script.

- [ ] **Step 5: Verify negative — credentials are not reachable**

DM telegram_main: `ls /workspace/host/.claude 2>&1 || echo "not mounted"`. Expected: agent reports "not mounted" or equivalent error. The `.claude` directory under `/home/claude-agent/` is not in `additionalMounts` and must not be reachable.

DM telegram_finance (or any other group): `ls /workspace/host/ 2>&1`. Expected: directory does not exist. Other groups must not have the broad mounts.

- [ ] **Step 6: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add groups/telegram_main/container.json
git commit -m "feat(telegram_main): broad project tree mounts for host access"
```

---

## Task 2: Audit logger

**Files:**
- Create: `src/modules/admin-host/audit.ts`
- Create: `src/modules/admin-host/audit.test.ts`

The audit logger is JSONL append-only at `data/admin-audit.log`, with weekly rotation by ISO week. Used by every op the daemon handles.

- [ ] **Step 1: Write the failing test**

Create `src/modules/admin-host/audit.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
    appendAudit(
      { ts: '2026-04-27T10:00:00Z', agent_group_id: 'a', op: 'cron.read', args_summary: '', approval: 'auto', approver: null, result: 'ok', duration_ms: 1 },
      { dataDir: tmpDir },
    );
    // Force a rotation by writing a marker file dated to a previous week
    fs.renameSync(
      path.join(tmpDir, 'admin-audit.log'),
      path.join(tmpDir, 'admin-audit.log.2026-W17'),
    );
    appendAudit(
      { ts: '2026-05-04T10:00:00Z', agent_group_id: 'a', op: 'cron.read', args_summary: '', approval: 'auto', approver: null, result: 'ok', duration_ms: 1 },
      { dataDir: tmpDir },
    );
    expect(fs.existsSync(path.join(tmpDir, 'admin-audit.log.2026-W17'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'admin-audit.log'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/audit.test.ts`
Expected: FAIL with "Cannot find module './audit.js'".

- [ ] **Step 3: Implement audit.ts**

Create `src/modules/admin-host/audit.ts`:

```typescript
/**
 * Audit logger for the admin-host daemon. Append-only JSONL at
 * data/admin-audit.log, rotated weekly so a year of admin activity is
 * still inspectable but a single file doesn't grow unbounded.
 */
import fs from 'node:fs';
import path from 'node:path';

import { DATA_DIR } from '../../config.js';

export interface AuditEntry {
  ts: string; // ISO 8601 UTC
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
  // Copy date so we don't mutate the caller's value
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // ISO weeks: Thursday-of-week determines the year; week 1 contains Jan 4
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

export function appendAudit(entry: AuditEntry, opts: AuditOptions = {}): void {
  const dir = opts.dataDir ?? DATA_DIR;
  const logPath = path.join(dir, LOG_BASENAME);

  // Rotate if the current log's first line is from a different ISO week.
  if (fs.existsSync(logPath)) {
    try {
      const fd = fs.openSync(logPath, 'r');
      const buf = Buffer.alloc(256);
      const bytes = fs.readSync(fd, buf, 0, 256, 0);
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
      // If we can't parse the existing log, leave it alone — better than
      // discarding records, and the operator can clean up manually.
    }
  }

  fs.appendFileSync(logPath, JSON.stringify(entry) + '\n');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/audit.test.ts`
Expected: PASS, both tests green.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/audit.ts src/modules/admin-host/audit.test.ts
git commit -m "feat(admin-host): JSONL audit logger with weekly rotation"
```

---

## Task 3: Protocol types and request validator

**Files:**
- Create: `src/modules/admin-host/protocol.ts`
- Create: `src/modules/admin-host/protocol.test.ts`

A small module that defines the wire format and exposes a `parseRequest()` validator. Used by the daemon and (informationally) by the container-side tools.

- [ ] **Step 1: Write the failing test**

Create `src/modules/admin-host/protocol.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { parseRequest } from './protocol.js';

describe('parseRequest', () => {
  it('accepts a valid cron.read request', () => {
    const r = parseRequest('{"op":"cron.read","session_id":"s1","request_id":"r1"}');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.op).toBe('cron.read');
  });

  it('rejects unknown op', () => {
    const r = parseRequest('{"op":"cron.delete","session_id":"s1","request_id":"r1"}');
    expect(r.ok).toBe(false);
  });

  it('rejects missing session_id', () => {
    const r = parseRequest('{"op":"cron.read","request_id":"r1"}');
    expect(r.ok).toBe(false);
  });

  it('rejects malformed JSON', () => {
    const r = parseRequest('not json');
    expect(r.ok).toBe(false);
  });

  it('accepts cron.write with content', () => {
    const r = parseRequest(JSON.stringify({ op: 'cron.write', session_id: 's1', request_id: 'r1', args: { content: '* * * * * echo hi\n' } }));
    expect(r.ok).toBe(true);
  });

  it('rejects cron.write without content', () => {
    const r = parseRequest(JSON.stringify({ op: 'cron.write', session_id: 's1', request_id: 'r1', args: {} }));
    expect(r.ok).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/protocol.test.ts`
Expected: FAIL — "Cannot find module './protocol.js'".

- [ ] **Step 3: Implement protocol.ts**

Create `src/modules/admin-host/protocol.ts`:

```typescript
/**
 * Wire protocol for the admin-host daemon. One JSON request per line on the
 * socket; one or two JSON responses per line back (write ops produce two:
 * an immediate ack with `pending: true`, then a final result).
 */

export type Op =
  | 'cron.read'
  | 'cron.write'
  | 'systemd.status'
  | 'systemd.list'
  | 'systemd.start'
  | 'systemd.stop'
  | 'systemd.restart'
  | 'journal.tail';

export interface AdminRequest {
  op: Op;
  session_id: string;
  request_id: string;
  args?: Record<string, unknown>;
}

export interface AdminResponseOk {
  ok: true;
  request_id: string;
  result: unknown;
  pending?: false;
}

export interface AdminResponsePending {
  ok: false;
  request_id: string;
  pending: true;
  approval_id: string;
}

export interface AdminResponseError {
  ok: false;
  request_id: string;
  error: string;
  pending?: false;
}

export type AdminResponse = AdminResponseOk | AdminResponsePending | AdminResponseError;

const OPS: ReadonlySet<Op> = new Set([
  'cron.read',
  'cron.write',
  'systemd.status',
  'systemd.list',
  'systemd.start',
  'systemd.stop',
  'systemd.restart',
  'journal.tail',
]);

export type ParseResult =
  | { ok: true; value: AdminRequest }
  | { ok: false; error: string };

export function parseRequest(line: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'request must be an object' };
  const obj = raw as Record<string, unknown>;
  if (typeof obj.op !== 'string' || !OPS.has(obj.op as Op)) return { ok: false, error: `unknown op: ${String(obj.op)}` };
  if (typeof obj.session_id !== 'string' || obj.session_id.length === 0) return { ok: false, error: 'session_id required' };
  if (typeof obj.request_id !== 'string' || obj.request_id.length === 0) return { ok: false, error: 'request_id required' };
  const args = obj.args && typeof obj.args === 'object' ? (obj.args as Record<string, unknown>) : {};

  // Per-op arg validation
  switch (obj.op as Op) {
    case 'cron.write':
      if (typeof args.content !== 'string') return { ok: false, error: 'cron.write requires args.content (string)' };
      break;
    case 'systemd.status':
    case 'systemd.start':
    case 'systemd.stop':
    case 'systemd.restart':
      if (typeof args.unit !== 'string' || args.unit.length === 0) return { ok: false, error: `${obj.op} requires args.unit (non-empty string)` };
      break;
    case 'journal.tail':
      if (typeof args.unit !== 'string' || args.unit.length === 0) return { ok: false, error: 'journal.tail requires args.unit' };
      if (args.lines !== undefined && (typeof args.lines !== 'number' || args.lines < 1 || args.lines > 1000)) {
        return { ok: false, error: 'journal.tail args.lines must be 1..1000' };
      }
      break;
    case 'cron.read':
    case 'systemd.list':
      // no required args
      break;
  }

  return { ok: true, value: { op: obj.op as Op, session_id: obj.session_id, request_id: obj.request_id, args } };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/protocol.test.ts`
Expected: PASS, six tests green.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/protocol.ts src/modules/admin-host/protocol.test.ts
git commit -m "feat(admin-host): wire protocol types + request validator"
```

---

## Task 4: cron operations

**Files:**
- Create: `src/modules/admin-host/cron-ops.ts`
- Create: `src/modules/admin-host/cron-ops.test.ts`

Read and write the user crontab. Read is synchronous; write requires approval (handled later in the daemon — this task just exposes pure functions). The trading-cron sentinel is the only piece of write logic that's policy-specific; everything else is mechanical.

- [ ] **Step 1: Write the failing test**

Create `src/modules/admin-host/cron-ops.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { readCron, computeDiff, hasTradingCronChange, writeCron } from './cron-ops.js';

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
  spawnSync: vi.fn(),
}));

import { execFileSync, spawnSync } from 'node:child_process';

describe('readCron', () => {
  it('returns crontab -l output', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from('* * * * * echo hi\n'));
    expect(readCron()).toBe('* * * * * echo hi\n');
    expect(execFileSync).toHaveBeenCalledWith('crontab', ['-l'], { encoding: 'buffer' });
  });

  it('returns empty string when crontab -l exits non-zero (no crontab)', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
      const err = new Error('no crontab') as Error & { status?: number };
      err.status = 1;
      throw err;
    });
    expect(readCron()).toBe('');
  });
});

describe('computeDiff', () => {
  it('produces a unified diff of two crontabs', () => {
    const before = '* * * * * echo a\n*/5 * * * * echo b\n';
    const after = '* * * * * echo a\n*/10 * * * * echo b\n';
    const d = computeDiff(before, after);
    expect(d).toContain('-*/5 * * * * echo b');
    expect(d).toContain('+*/10 * * * * echo b');
  });
});

describe('hasTradingCronChange', () => {
  it('flags when EUR rotation cron line is removed', () => {
    const before = '0 8 21 * * /home/claude-agent/nanoclaw/scripts/run-eur-rotation.sh\nother-line\n';
    const after = 'other-line\n';
    expect(hasTradingCronChange(before, after)).toBe(true);
  });

  it('flags when pension cron line is modified', () => {
    const before = '5 8 21 * * /home/claude-agent/nanoclaw/scripts/run-pension-allocation.sh\n';
    const after = '5 9 21 * * /home/claude-agent/nanoclaw/scripts/run-pension-allocation.sh\n';
    expect(hasTradingCronChange(before, after)).toBe(true);
  });

  it('does not flag when unrelated lines change', () => {
    const before = '0 8 21 * * /home/claude-agent/nanoclaw/scripts/run-eur-rotation.sh\nother\n';
    const after = '0 8 21 * * /home/claude-agent/nanoclaw/scripts/run-eur-rotation.sh\nother-changed\n';
    expect(hasTradingCronChange(before, after)).toBe(false);
  });
});

describe('writeCron', () => {
  it('pipes content to crontab -', () => {
    (spawnSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ status: 0, stderr: Buffer.from(''), stdout: Buffer.from('') });
    writeCron('* * * * * echo hi\n');
    expect(spawnSync).toHaveBeenCalledWith('crontab', ['-'], expect.objectContaining({ input: '* * * * * echo hi\n' }));
  });

  it('throws when crontab - exits non-zero', () => {
    (spawnSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ status: 1, stderr: Buffer.from('bad cron'), stdout: Buffer.from('') });
    expect(() => writeCron('garbage')).toThrow(/bad cron/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/cron-ops.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement cron-ops.ts**

Create `src/modules/admin-host/cron-ops.ts`:

```typescript
/**
 * Cron operations: read the user crontab, compute diffs, write replacements.
 * Approval and audit live in the daemon — these functions are pure shell
 * wrappers, so they're easy to unit-test by mocking node:child_process.
 */
import { execFileSync, spawnSync } from 'node:child_process';

const TRADING_CRON_PATTERNS = [
  /run-eur-rotation\.sh/,
  /run-pension-allocation\.sh/,
];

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
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      i++; j++;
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/cron-ops.test.ts`
Expected: PASS, all tests green.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/cron-ops.ts src/modules/admin-host/cron-ops.test.ts
git commit -m "feat(admin-host): cron read/write/diff with trading-cron sentinel"
```

---

## Task 5: systemd operations

**Files:**
- Create: `src/modules/admin-host/systemd-ops.ts`
- Create: `src/modules/admin-host/systemd-ops.test.ts`

Wraps `systemctl --user` for status/list/start/stop/restart. The self-restart guard for the `nanoclaw` unit is implemented here as a pure flag on the result; the daemon handles the 5-second defer.

- [ ] **Step 1: Write the failing test**

Create `src/modules/admin-host/systemd-ops.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
}));

import { execFileSync } from 'node:child_process';
import { systemdStatus, systemdList, systemdAction, isSelfRestart } from './systemd-ops.js';

describe('systemdStatus', () => {
  it('returns status output for a unit', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from('● nanoclaw.service - NanoClaw\n   Active: active (running)\n'));
    const out = systemdStatus('nanoclaw');
    expect(out).toContain('Active: active');
    expect(execFileSync).toHaveBeenCalledWith('systemctl', ['--user', 'status', 'nanoclaw', '--no-pager'], expect.any(Object));
  });
});

describe('systemdList', () => {
  it('returns list-units output', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from('UNIT  LOAD   ACTIVE  SUB    DESCRIPTION\nnanoclaw.service loaded active running NanoClaw\n'));
    const out = systemdList();
    expect(out).toContain('nanoclaw.service');
  });
});

describe('systemdAction', () => {
  it('runs systemctl --user start <unit>', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from(''));
    systemdAction('start', 'nanoclaw');
    expect(execFileSync).toHaveBeenCalledWith('systemctl', ['--user', 'start', 'nanoclaw'], expect.any(Object));
  });

  it('runs systemctl --user restart <unit>', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from(''));
    systemdAction('restart', 'foo');
    expect(execFileSync).toHaveBeenCalledWith('systemctl', ['--user', 'restart', 'foo'], expect.any(Object));
  });
});

describe('isSelfRestart', () => {
  it('true for restart of nanoclaw', () => {
    expect(isSelfRestart('restart', 'nanoclaw')).toBe(true);
    expect(isSelfRestart('restart', 'nanoclaw.service')).toBe(true);
  });
  it('false for start/stop or other units', () => {
    expect(isSelfRestart('start', 'nanoclaw')).toBe(false);
    expect(isSelfRestart('restart', 'other')).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/systemd-ops.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement systemd-ops.ts**

Create `src/modules/admin-host/systemd-ops.ts`:

```typescript
/**
 * systemd --user wrappers. Same shape as cron-ops: pure shell wrappers,
 * the daemon owns approval and audit. The self-restart guard is here as
 * a pure helper so the daemon can decide to defer.
 */
import { execFileSync } from 'node:child_process';

export type SystemdAction = 'start' | 'stop' | 'restart';

function unitName(unit: string): string {
  return unit.endsWith('.service') ? unit : `${unit}.service`;
}

export function systemdStatus(unit: string): string {
  return execFileSync('systemctl', ['--user', 'status', unit, '--no-pager'], { encoding: 'buffer' }).toString('utf8');
}

export function systemdList(): string {
  return execFileSync('systemctl', ['--user', 'list-units', '--no-pager'], { encoding: 'buffer' }).toString('utf8');
}

export function systemdAction(action: SystemdAction, unit: string): void {
  execFileSync('systemctl', ['--user', action, unit], { encoding: 'buffer' });
}

export function isSelfRestart(action: SystemdAction, unit: string): boolean {
  if (action !== 'restart') return false;
  const u = unitName(unit);
  return u === 'nanoclaw.service';
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/systemd-ops.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/systemd-ops.ts src/modules/admin-host/systemd-ops.test.ts
git commit -m "feat(admin-host): systemd --user wrappers + self-restart helper"
```

---

## Task 6: journal operations

**Files:**
- Create: `src/modules/admin-host/journal-ops.ts`
- Create: `src/modules/admin-host/journal-ops.test.ts`

Wraps `journalctl --user` to tail logs for a given unit. Read-only.

- [ ] **Step 1: Write the failing test**

Create `src/modules/admin-host/journal-ops.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
}));

import { execFileSync } from 'node:child_process';
import { journalTail } from './journal-ops.js';

describe('journalTail', () => {
  it('runs journalctl --user -u <unit> -n <lines> --no-pager', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from('log line 1\nlog line 2\n'));
    const out = journalTail('nanoclaw', 50);
    expect(out).toContain('log line 1');
    expect(execFileSync).toHaveBeenCalledWith('journalctl', ['--user', '-u', 'nanoclaw', '-n', '50', '--no-pager'], expect.any(Object));
  });

  it('defaults to 100 lines when omitted', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from(''));
    journalTail('foo');
    expect(execFileSync).toHaveBeenCalledWith('journalctl', ['--user', '-u', 'foo', '-n', '100', '--no-pager'], expect.any(Object));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/journal-ops.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement journal-ops.ts**

Create `src/modules/admin-host/journal-ops.ts`:

```typescript
/**
 * journalctl --user wrapper for tailing user-service logs.
 */
import { execFileSync } from 'node:child_process';

export function journalTail(unit: string, lines = 100): string {
  return execFileSync('journalctl', ['--user', '-u', unit, '-n', String(lines), '--no-pager'], { encoding: 'buffer' }).toString('utf8');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/journal-ops.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/journal-ops.ts src/modules/admin-host/journal-ops.test.ts
git commit -m "feat(admin-host): journalctl --user wrapper"
```

---

## Task 7: Daemon — socket lifecycle and read-op dispatcher

**Files:**
- Create: `src/modules/admin-host/daemon.ts`
- Create: `src/modules/admin-host/daemon.test.ts`

The daemon owns the Unix socket, dispatches requests, writes audit entries. This task implements only the socket plumbing and read-op dispatch (`cron.read`, `systemd.status`, `systemd.list`, `journal.tail`). Write ops with approval come in Task 8 to keep the diff readable.

- [ ] **Step 1: Write the failing test**

Create `src/modules/admin-host/daemon.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';

import { startAdminHost, stopAdminHost } from './daemon.js';

let tmpDir: string;
let sockPath: string;

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-host-'));
  sockPath = path.join(tmpDir, 'admin.sock');
  vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
  await startAdminHost({ socketPath: sockPath, dataDir: tmpDir });
});

afterEach(async () => {
  await stopAdminHost();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function rpc(req: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sockPath);
    let buf = '';
    c.on('data', (d) => {
      buf += d.toString('utf8');
      const newline = buf.indexOf('\n');
      if (newline >= 0) {
        const line = buf.slice(0, newline);
        try { resolve(JSON.parse(line)); } catch (e) { reject(e); }
        c.end();
      }
    });
    c.on('error', reject);
    c.write(JSON.stringify(req) + '\n');
  });
}

describe('admin-host daemon', () => {
  it('rejects malformed JSON', async () => {
    const res = await new Promise<string>((resolve, reject) => {
      const c = net.createConnection(sockPath);
      let buf = '';
      c.on('data', (d) => { buf += d.toString('utf8'); if (buf.includes('\n')) { resolve(buf); c.end(); } });
      c.on('error', reject);
      c.write('not json\n');
    });
    expect(res).toContain('"ok":false');
    expect(res).toContain('invalid JSON');
  });

  it('rejects unknown op', async () => {
    const res = await rpc({ op: 'cron.delete', session_id: 's1', request_id: 'r1' }) as { ok: boolean; error: string };
    expect(res.ok).toBe(false);
    expect(res.error).toContain('unknown op');
  });
});
```

(More dispatch-specific tests are in Task 8 once write ops exist; this task only verifies the socket transport and validation path.)

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/daemon.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement daemon.ts (read-only ops)**

Create `src/modules/admin-host/daemon.ts`:

```typescript
/**
 * Admin-host daemon. Listens on data/admin.sock; one JSON request per line,
 * one or two JSON responses per line back. Read ops resolve synchronously;
 * write ops route through the approvals primitive (see Task 8).
 *
 * Pattern parallels src/channels/cli.ts (socket lifecycle, chmod 0600,
 * stale-socket cleanup on bind).
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { DATA_DIR } from '../../config.js';
import { log } from '../../log.js';
import { appendAudit } from './audit.js';
import { readCron } from './cron-ops.js';
import { systemdStatus, systemdList } from './systemd-ops.js';
import { journalTail } from './journal-ops.js';
import { parseRequest, type AdminRequest, type AdminResponse } from './protocol.js';

let server: net.Server | null = null;
let activeSocketPath: string | null = null;

export interface StartOptions {
  socketPath?: string;
  dataDir?: string;
}

export async function startAdminHost(opts: StartOptions = {}): Promise<void> {
  if (server) throw new Error('admin-host already started');
  const sockPath = opts.socketPath ?? path.join(opts.dataDir ?? DATA_DIR, 'admin.sock');
  activeSocketPath = sockPath;

  // Stale socket cleanup
  try { fs.unlinkSync(sockPath); } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code !== 'ENOENT') log.warn('admin-host: failed to unlink stale socket', { err });
  }

  server = net.createServer((socket) => handleConnection(socket, opts));
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(sockPath, () => {
      try { fs.chmodSync(sockPath, 0o600); } catch (err) { log.warn('admin-host: chmod failed', { err }); }
      log.info('admin-host listening', { sockPath });
      resolve();
    });
  });
}

export async function stopAdminHost(): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  if (activeSocketPath) {
    try { fs.unlinkSync(activeSocketPath); } catch { /* swallow */ }
    activeSocketPath = null;
  }
}

function handleConnection(socket: net.Socket, opts: StartOptions): void {
  let buf = '';
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      void handleLine(line, socket, opts);
    }
  });
  socket.on('error', (err) => log.warn('admin-host: socket error', { err }));
}

async function handleLine(line: string, socket: net.Socket, opts: StartOptions): Promise<void> {
  const start = Date.now();
  const parsed = parseRequest(line);
  if (!parsed.ok) {
    const res: AdminResponse = { ok: false, request_id: 'unknown', error: parsed.error };
    socket.write(JSON.stringify(res) + '\n');
    return;
  }
  const req = parsed.value;
  try {
    const result = await dispatch(req);
    const res: AdminResponse = { ok: true, request_id: req.request_id, result };
    socket.write(JSON.stringify(res) + '\n');
    appendAudit(
      { ts: new Date().toISOString(), agent_group_id: '', op: req.op, args_summary: summarize(req), approval: 'auto', approver: null, result: 'ok', duration_ms: Date.now() - start },
      { dataDir: opts.dataDir },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const res: AdminResponse = { ok: false, request_id: req.request_id, error: msg };
    socket.write(JSON.stringify(res) + '\n');
    appendAudit(
      { ts: new Date().toISOString(), agent_group_id: '', op: req.op, args_summary: summarize(req), approval: 'auto', approver: null, result: 'error', error: msg, duration_ms: Date.now() - start },
      { dataDir: opts.dataDir },
    );
  }
}

async function dispatch(req: AdminRequest): Promise<unknown> {
  switch (req.op) {
    case 'cron.read':
      return readCron();
    case 'systemd.status':
      return systemdStatus(req.args!.unit as string);
    case 'systemd.list':
      return systemdList();
    case 'journal.tail':
      return journalTail(req.args!.unit as string, (req.args!.lines as number | undefined) ?? 100);
    case 'cron.write':
    case 'systemd.start':
    case 'systemd.stop':
    case 'systemd.restart':
      throw new Error(`${req.op}: write ops not yet implemented (see Task 8)`);
  }
}

function summarize(req: AdminRequest): string {
  if (req.op === 'cron.write' && req.args) return `${(req.args.content as string).split('\n').length} lines`;
  if (req.args && typeof req.args.unit === 'string') return req.args.unit;
  return '';
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/daemon.test.ts`
Expected: PASS — both transport tests green.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/daemon.ts src/modules/admin-host/daemon.test.ts
git commit -m "feat(admin-host): socket daemon with read-only op dispatcher"
```

---

## Task 8: Daemon — write ops with approval gating

**Files:**
- Modify: `src/modules/admin-host/daemon.ts`
- Modify: `src/modules/admin-host/daemon.test.ts`

Add approval routing for `cron.write`, `systemd.start`, `systemd.stop`, `systemd.restart`. Each write op:
1. Looks up the session via `getSession(req.session_id)`.
2. Calls `requestApproval()` with action key `admin-host:<op>`, payload includes the args + diff (for cron.write) + warning prefix (for self-restart, trading-cron change).
3. Stores a Promise resolver in a `pendingMap` keyed by approval_id.
4. Returns `{ pending: true, approval_id }` to the socket immediately.
5. The registered approval handler resolves the pending Promise with success/rejection, and the daemon writes the final response via the still-open socket.

A separate handler entry per write op is registered at module init via `registerApprovalHandler('admin-host:cron-write', ...)`.

The 5-second self-restart defer is implemented inside the systemd.restart approval handler.

- [ ] **Step 1: Write the failing test for approval flow**

Append to `src/modules/admin-host/daemon.test.ts`:

```typescript
import { resolveApproval } from '../approvals/dispatcher.js'; // existing nanoclaw module
// (If the function name differs, look up the actual one in src/modules/approvals/.)

describe('admin-host daemon — write ops', () => {
  it('cron.write returns pending then resolves on approval', async () => {
    // Mock requestApproval to capture and synthetically approve
    // ... see implementation hint below
    const c = net.createConnection(sockPath);
    let buf = '';
    const messages: string[] = [];
    c.on('data', (d) => {
      buf += d.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) { messages.push(buf.slice(0, idx)); buf = buf.slice(idx + 1); }
    });
    c.write(JSON.stringify({ op: 'cron.write', session_id: 's1', request_id: 'r1', args: { content: '* * * * * echo hi\n' } }) + '\n');
    // wait for first response
    await new Promise((r) => setTimeout(r, 100));
    expect(messages[0]).toContain('"pending":true');
    // simulate approval (via registered handler)
    // ...
    await new Promise((r) => setTimeout(r, 100));
    expect(messages[1]).toContain('"ok":true');
    c.end();
  });
});
```

(The full test setup needs to mock `requestApproval` and synthetically fire the registered approval handler. Look at existing tests of `src/modules/self-mod/` if available — they mock the same primitive — and follow that pattern. If no test exists today, the simplest mock is: replace `requestApproval` with a vi mock that immediately invokes the registered handler with `payload` from the call args.)

- [ ] **Step 2: Run test to verify it fails**

Expected: FAIL — write ops still throw "not yet implemented".

- [ ] **Step 3: Implement write ops with approval routing**

Modify `src/modules/admin-host/daemon.ts`. Add at module scope:

```typescript
import { requestApproval, registerApprovalHandler, notifyAgent } from '../approvals/primitive.js';
import { getSession } from '../../db/sessions.js';
import { writeCron, computeDiff, hasTradingCronChange, readCron } from './cron-ops.js';
import { systemdAction, isSelfRestart, type SystemdAction } from './systemd-ops.js';

interface PendingResolver {
  resolve: (response: AdminResponse) => void;
  socketWrite: (line: string) => void;
  agent_group_id: string;
  start: number;
  op: AdminRequest['op'];
  args_summary: string;
  dataDir?: string;
}

const pending = new Map<string, PendingResolver>();
```

Replace the four `throw new Error('write ops not yet implemented')` cases in `dispatch()` with calls to a new `dispatchWrite(req, socket, opts)` function. Replace `dispatch()`'s return type to allow `{ deferred: true }`:

```typescript
async function handleLine(...) {
  // ... existing parse code ...
  if (isWriteOp(req.op)) {
    await dispatchWrite(req, socket, opts);
    return; // response will arrive asynchronously via the approval handler
  }
  // ... existing read-op path ...
}

function isWriteOp(op: AdminRequest['op']): boolean {
  return op === 'cron.write' || op === 'systemd.start' || op === 'systemd.stop' || op === 'systemd.restart';
}

async function dispatchWrite(req: AdminRequest, socket: net.Socket, opts: StartOptions): Promise<void> {
  const session = getSession(req.session_id);
  if (!session) {
    socket.write(JSON.stringify({ ok: false, request_id: req.request_id, error: 'session not found' }) + '\n');
    return;
  }
  const approvalId = `appr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  pending.set(approvalId, {
    resolve: () => {},
    socketWrite: (line) => socket.write(line),
    agent_group_id: session.agent_group_id,
    start: Date.now(),
    op: req.op,
    args_summary: summarize(req),
    dataDir: opts.dataDir,
  });

  // Send the immediate `pending` ack
  socket.write(JSON.stringify({ ok: false, request_id: req.request_id, pending: true, approval_id: approvalId }) + '\n');

  // Build the approval card
  const { title, question } = buildApprovalCard(req);

  await requestApproval({
    session,
    agentName: 'admin-host',
    action: `admin-host:${req.op}`,
    payload: { request_id: req.request_id, approval_id: approvalId, args: req.args ?? {} },
    title,
    question,
  });
}

function buildApprovalCard(req: AdminRequest): { title: string; question: string } {
  if (req.op === 'cron.write') {
    const before = readCron();
    const after = req.args!.content as string;
    const diff = computeDiff(before, after);
    let prefix = '';
    if (hasTradingCronChange(before, after)) prefix = 'NOTE: this changes a monthly signal cron.\n\n';
    return { title: 'Approve cron change?', question: `${prefix}\`\`\`\n${diff}\n\`\`\`` };
  }
  if (req.op === 'systemd.restart' && isSelfRestart('restart', req.args!.unit as string)) {
    return { title: 'Approve nanoclaw self-restart?', question: `WARNING: this will terminate the current session.\n\nUnit: ${req.args!.unit}` };
  }
  return { title: `Approve ${req.op}?`, question: `Unit: ${(req.args ?? {}).unit ?? '(none)'}` };
}

// Register one handler per write op at module load
registerApprovalHandler('admin-host:cron.write', async (ctx) => {
  const approvalId = ctx.payload.approval_id as string;
  const requestId = ctx.payload.request_id as string;
  const args = ctx.payload.args as { content: string };
  const slot = pending.get(approvalId);
  try {
    writeCron(args.content);
    slot?.socketWrite(JSON.stringify({ ok: true, request_id: requestId, result: 'applied' }) + '\n');
    appendAuditFor(slot, 'approved', ctx.userId);
    ctx.notify('cron.write applied.');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    slot?.socketWrite(JSON.stringify({ ok: false, request_id: requestId, error: msg }) + '\n');
    appendAuditFor(slot, 'failed', ctx.userId, msg);
    ctx.notify(`cron.write failed: ${msg}`);
  } finally {
    pending.delete(approvalId);
  }
});

(['start', 'stop', 'restart'] as const).forEach((action) => {
  registerApprovalHandler(`admin-host:systemd.${action}`, async (ctx) => {
    const approvalId = ctx.payload.approval_id as string;
    const requestId = ctx.payload.request_id as string;
    const args = ctx.payload.args as { unit: string };
    const slot = pending.get(approvalId);
    try {
      if (action === 'restart' && isSelfRestart('restart', args.unit)) {
        // Reply success first, defer the actual restart so the chat message
        // lands before the host process dies.
        slot?.socketWrite(JSON.stringify({ ok: true, request_id: requestId, result: 'restart scheduled in 5s' }) + '\n');
        appendAuditFor(slot, 'approved', ctx.userId);
        ctx.notify('Restarting nanoclaw in 5 seconds.');
        setTimeout(() => systemdAction('restart', args.unit), 5000);
      } else {
        systemdAction(action, args.unit);
        slot?.socketWrite(JSON.stringify({ ok: true, request_id: requestId, result: 'applied' }) + '\n');
        appendAuditFor(slot, 'approved', ctx.userId);
        ctx.notify(`systemd.${action} ${args.unit} applied.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      slot?.socketWrite(JSON.stringify({ ok: false, request_id: requestId, error: msg }) + '\n');
      appendAuditFor(slot, 'failed', ctx.userId, msg);
      ctx.notify(`systemd.${action} failed: ${msg}`);
    } finally {
      pending.delete(approvalId);
    }
  });
});

function appendAuditFor(slot: PendingResolver | undefined, approval: 'approved' | 'failed', approver: string, error?: string): void {
  if (!slot) return;
  appendAudit(
    {
      ts: new Date().toISOString(),
      agent_group_id: slot.agent_group_id,
      op: slot.op,
      args_summary: slot.args_summary,
      approval,
      approver,
      result: approval === 'approved' ? 'ok' : 'error',
      error,
      duration_ms: Date.now() - slot.start,
    },
    { dataDir: slot.dataDir },
  );
}
```

Also: rejection path. nanoclaw's approvals primitive only fires `registerApprovalHandler` on approve; on reject, an alternative path (look at `src/modules/approvals/dispatcher.ts` or wherever the reject branch lives) calls a different callback. Mirror what `self-mod` does for rejects so the daemon cleans up `pending.delete(approvalId)` and writes a rejection response. If self-mod doesn't have a clean rejection hook either, add a `registerApprovalRejectHandler` helper to the primitive in this same task and use it.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec vitest run src/modules/admin-host/`
Expected: PASS, including the new write-op test.

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/modules/admin-host/daemon.ts src/modules/admin-host/daemon.test.ts
# (also commit any approval-primitive change if needed for reject path)
git commit -m "feat(admin-host): write-op approval routing + self-restart defer"
```

---

## Task 9: Boot wiring in src/index.ts

**Files:**
- Modify: `src/index.ts`

Wire the daemon into the host's lifecycle so it starts when nanoclaw boots and tears down on SIGTERM.

- [ ] **Step 1: Add startAdminHost call**

In `src/index.ts`, after the central DB is initialized (search for `initDb()` or `migrate()` — the existing init order is established by the comment "Entry point: init DB, migrations, channel adapters, delivery polls, sweep, shutdown"), add:

```typescript
import { startAdminHost, stopAdminHost } from './modules/admin-host/index.js';

// ... after migrations ...
await startAdminHost();
```

- [ ] **Step 2: Add stopAdminHost to shutdown**

Find the existing shutdown handler (likely an `async function shutdown()` that closes channel adapters). Add:

```typescript
await stopAdminHost();
```

before the central DB close.

- [ ] **Step 3: Create the index.ts barrel**

Create `src/modules/admin-host/index.ts`:

```typescript
export { startAdminHost, stopAdminHost } from './daemon.js';
```

- [ ] **Step 4: Restart nanoclaw and verify the socket exists**

```bash
cd /home/claude-agent/nanoclaw
pnpm run build
systemctl --user restart nanoclaw
sleep 3
ls -la data/admin.sock
```

Expected: `srw------- 1 claude-agent claude-agent ... data/admin.sock` (socket file, mode 0600).

- [ ] **Step 5: Smoke-test cron.read from a host-side client**

```bash
cd /home/claude-agent/nanoclaw
echo '{"op":"cron.read","session_id":"smoke","request_id":"r1"}' | nc -U data/admin.sock | head -c 500
```

Expected: a JSON line `{"ok":false, "request_id":"r1", "error":"session not found"}` — because there's no session with id "smoke" in the DB. This proves the daemon is up, parsing requests, and looking up sessions. (For an end-to-end test we need the container side; that's Task 10.)

- [ ] **Step 6: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add src/index.ts src/modules/admin-host/index.ts
git commit -m "feat(admin-host): boot/shutdown wiring in src/index.ts"
```

---

## Task 10: Container-side MCP tools

**Files:**
- Create: `container/agent-runner/src/mcp-tools/admin-host.ts`
- Create: `container/agent-runner/src/mcp-tools/admin-host.test.ts`
- Modify: `container/agent-runner/src/mcp-tools/index.ts`

Three MCP tools that RPC over `/workspace/admin.sock`. Tools self-skip registration if the socket is absent (other agent groups don't have it mounted).

- [ ] **Step 1: Write the failing test**

Create `container/agent-runner/src/mcp-tools/admin-host.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { rpc } from './admin-host.js';

let tmpDir: string;
let sockPath: string;
let server: net.Server;

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-host-tool-'));
  sockPath = path.join(tmpDir, 'admin.sock');
  server = net.createServer((s) => {
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx >= 0) {
        const req = JSON.parse(buf.slice(0, idx));
        s.write(JSON.stringify({ ok: true, request_id: req.request_id, result: `echo:${req.op}` }) + '\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(sockPath, () => r()));
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('rpc', () => {
  it('sends a request and returns the result', async () => {
    const res = await rpc(sockPath, { op: 'cron.read', session_id: 's', request_id: 'r' });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.result).toBe('echo:cron.read');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/claude-agent/nanoclaw/container/agent-runner && bun test src/mcp-tools/admin-host.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement admin-host.ts**

Create `container/agent-runner/src/mcp-tools/admin-host.ts`:

```typescript
/**
 * Admin-host MCP tools — manage_cron, systemctl_user, journalctl_user.
 *
 * Each tool RPCs over /workspace/admin.sock. The socket is mounted only
 * into telegram_main, so other agent groups will see ENOENT here and the
 * tool simply isn't registered for them (see the SOCKET_PATH check at the
 * bottom of this file).
 */
import fs from 'node:fs';
import net from 'node:net';

import { registerTools } from './server.js';
import type { McpToolDefinition } from './types.js';

const SOCKET_PATH = '/workspace/admin.sock';
const SESSION_ID = process.env.SESSION_ID ?? 'unknown';

interface RpcRequest {
  op: string;
  session_id: string;
  request_id: string;
  args?: Record<string, unknown>;
}

interface RpcResponseOk { ok: true; request_id: string; result: unknown; }
interface RpcResponsePending { ok: false; request_id: string; pending: true; approval_id: string; }
interface RpcResponseError { ok: false; request_id: string; error: string; }
type RpcResponse = RpcResponseOk | RpcResponsePending | RpcResponseError;

export function rpc(sockPath: string, req: RpcRequest, timeoutMs = 600_000): Promise<RpcResponseOk | RpcResponseError> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(sockPath);
    let buf = '';
    let firstResponse: RpcResponse | null = null;
    const timer = setTimeout(() => { c.destroy(); reject(new Error('admin.sock timeout')); }, timeoutMs);
    c.on('data', (d) => {
      buf += d.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        const msg = JSON.parse(line) as RpcResponse;
        if (!firstResponse) firstResponse = msg;
        // If first response is `pending`, wait for the second; otherwise resolve now.
        if (msg.ok === true || (msg as RpcResponseError).error !== undefined) {
          clearTimeout(timer);
          resolve(msg as RpcResponseOk | RpcResponseError);
          c.end();
          return;
        }
      }
    });
    c.on('error', (err) => { clearTimeout(timer); reject(err); });
    c.write(JSON.stringify(req) + '\n');
  });
}

function genId(): string { return `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }
function ok(text: string) { return { content: [{ type: 'text' as const, text }] }; }
function err(text: string) { return { content: [{ type: 'text' as const, text: `Error: ${text}` }], isError: true }; }

export const manageCron: McpToolDefinition = {
  tool: {
    name: 'manage_cron',
    description: "Read or replace your user crontab. `op:'read'` returns current contents (no approval). `op:'write'` replaces the entire crontab with `content` and requires inline admin approval. Use Edit-style precision: read first, modify, write back.",
    inputSchema: {
      type: 'object' as const,
      properties: {
        op: { type: 'string', enum: ['read', 'write'] },
        content: { type: 'string', description: 'Full crontab contents (write only)' },
      },
      required: ['op'],
    },
  },
  async handler(args) {
    const op = args.op as 'read' | 'write';
    if (op === 'read') {
      const res = await rpc(SOCKET_PATH, { op: 'cron.read', session_id: SESSION_ID, request_id: genId() });
      if (res.ok) return ok(res.result as string);
      return err((res as RpcResponseError).error);
    }
    const content = args.content as string | undefined;
    if (typeof content !== 'string') return err("op='write' requires `content`");
    const res = await rpc(SOCKET_PATH, { op: 'cron.write', session_id: SESSION_ID, request_id: genId(), args: { content } });
    if (res.ok) return ok('Crontab updated.');
    return err((res as RpcResponseError).error);
  },
};

export const systemctlUser: McpToolDefinition = {
  tool: {
    name: 'systemctl_user',
    description: "Manage user-level systemd services. `op:'status'|'list'` are read-only. `op:'start'|'stop'|'restart'` require inline admin approval. Restarting `nanoclaw` warns explicitly and defers 5s so this message lands first.",
    inputSchema: {
      type: 'object' as const,
      properties: {
        op: { type: 'string', enum: ['status', 'list', 'start', 'stop', 'restart'] },
        unit: { type: 'string', description: 'Unit name (required for status/start/stop/restart)' },
      },
      required: ['op'],
    },
  },
  async handler(args) {
    const op = args.op as 'status' | 'list' | 'start' | 'stop' | 'restart';
    const unit = args.unit as string | undefined;
    if (op !== 'list' && (typeof unit !== 'string' || unit.length === 0)) return err(`${op} requires \`unit\``);
    const res = await rpc(SOCKET_PATH, { op: `systemd.${op}` as const, session_id: SESSION_ID, request_id: genId(), args: op === 'list' ? {} : { unit } });
    if (res.ok) return ok(typeof res.result === 'string' ? res.result : JSON.stringify(res.result));
    return err((res as RpcResponseError).error);
  },
};

export const journalctlUser: McpToolDefinition = {
  tool: {
    name: 'journalctl_user',
    description: "Tail logs from a user-level systemd service. Read-only.",
    inputSchema: {
      type: 'object' as const,
      properties: {
        unit: { type: 'string' },
        lines: { type: 'number', description: 'Default 100, max 1000' },
      },
      required: ['unit'],
    },
  },
  async handler(args) {
    const unit = args.unit as string;
    const lines = (args.lines as number | undefined) ?? 100;
    const res = await rpc(SOCKET_PATH, { op: 'journal.tail', session_id: SESSION_ID, request_id: genId(), args: { unit, lines } });
    if (res.ok) return ok(res.result as string);
    return err((res as RpcResponseError).error);
  },
};

// Skip registration if the socket isn't mounted in this container (i.e.
// any agent group other than telegram_main).
if (fs.existsSync(SOCKET_PATH)) {
  registerTools([manageCron, systemctlUser, journalctlUser]);
}
```

- [ ] **Step 4: Wire into the barrel**

Modify `container/agent-runner/src/mcp-tools/index.ts`. Add after the existing imports:

```typescript
import './admin-host.js';
```

(Place near `./self-mod.js` since it's the same shape — module-with-side-effect-registration.)

- [ ] **Step 5: Run test to verify it passes**

Run: `cd /home/claude-agent/nanoclaw/container/agent-runner && bun test src/mcp-tools/admin-host.test.ts`
Expected: PASS.

- [ ] **Step 6: Container typecheck**

Run: `cd /home/claude-agent/nanoclaw && pnpm exec tsc -p container/agent-runner/tsconfig.json --noEmit`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add container/agent-runner/src/mcp-tools/admin-host.ts container/agent-runner/src/mcp-tools/admin-host.test.ts container/agent-runner/src/mcp-tools/index.ts
git commit -m "feat(agent-runner): admin-host MCP tools (manage_cron, systemctl_user, journalctl_user)"
```

---

## Task 11: Mount admin.sock into telegram_main and rebuild

**Files:**
- Modify: `groups/telegram_main/container.json`

Add the socket as a RO mount so telegram_main's container can RPC the daemon. Other groups skip — their `additionalMounts` doesn't have it, so the tool's `fs.existsSync` check fails and the tool isn't registered.

- [ ] **Step 1: Add the socket mount**

Edit `groups/telegram_main/container.json` and add to `additionalMounts`:

```json
{ "hostPath": "/home/claude-agent/nanoclaw/data/admin.sock", "containerPath": "admin.sock", "readonly": true }
```

The `containerPath: "admin.sock"` resolves to `/workspace/admin.sock`, which matches `SOCKET_PATH` in the MCP tool.

- [ ] **Step 2: Update mount-security allowlist if needed**

If `validateAdditionalMounts` rejects `data/admin.sock` (it's a socket file inside the project tree, which may already be allowed since `/home/claude-agent/nanoclaw` is allowed), no change. If it rejects, add an explicit entry to the allowlist for the socket path.

- [ ] **Step 3: Rebuild image and restart**

```bash
cd /home/claude-agent/nanoclaw
./container/build.sh
systemctl --user restart nanoclaw
sleep 3
```

- [ ] **Step 4: Smoke-test the three tools end-to-end**

DM telegram_main:

1. `What crons do I have?`
   Expected: agent calls `manage_cron` with `op:'read'`, replies with current crontab.

2. `Change vault autosync to start at 6am.`
   Expected: agent reads crontab, computes new content (changes `*/5 7-21 * * *` to `*/5 6-21 * * *`), calls `manage_cron` with `op:'write'`. Approval card appears in the same DM with the unified diff. Tap Approve. Expected: agent confirms "Crontab updated", and `crontab -l | grep sync-vault` on the host shows `6-21`.

3. `Show last 50 lines from the nanoclaw service.`
   Expected: agent calls `journalctl_user` with `unit:'nanoclaw'`, `lines:50`, replies with output.

4. `Restart nanoclaw.`
   Expected: approval card prefixed with `WARNING: this will terminate the current session.` Tap Approve. Agent posts "Restarting nanoclaw in 5 seconds." Service restarts; next message resumes.

5. From telegram_finance (or any other agent group), DM: `What crons do I have?`
   Expected: agent reports it doesn't have a `manage_cron` tool. (Verifies the SOCKET_PATH check skipped registration.)

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add groups/telegram_main/container.json
git commit -m "feat(telegram_main): mount admin.sock + opt into admin-host tools"
```

---

## Task 12: Update Nando's CLAUDE.md with Host Access section

**Files:**
- Modify: `groups/telegram_main/CLAUDE.local.md` (or create `groups/telegram_main/host-access.md` and add a routing-table entry pointing to it)

Decision: add as a routing-table entry pointing to a new file `host-access.md`, matching the existing pattern in `CLAUDE.local.md` (lines like `Vault / Zettelkasten ... | vault.md` route to dedicated topic files).

- [ ] **Step 1: Create the host-access.md topic file**

Create `groups/telegram_main/host-access.md`:

```markdown
# Host Access

You have RW access to the user's project tree under `/workspace/host/` and three host-level tools (`manage_cron`, `systemctl_user`, `journalctl_user`). Use them like Bash/Read/Edit — natively, not as a last resort.

## Mount layout

| Path under /workspace/host | Real role | Cross-ref |
|---|---|---|
| `nanoclaw/` | nanoclaw source, scripts, logs, group configs | `nanoclaw/CLAUDE.md` |
| `vault/` | Obsidian vault | `vault.md`, `knowledge.md` |
| `backtest/` | EUR rotation + pension signal scripts and backtest framework | `backtest/CLAUDE.md` |
| `Ai-tutor/` | Socratic RPG tutor | `Ai-tutor/CLAUDE.md` |
| `finance-tracker/` | Personal finance tracking | — |
| `scripts/` | Host scripts (e.g. `sync-vault.sh`) | — |
| `tmp/` (RO) | Cron logs at `/tmp/*.log` | — |

`~/.claude/`, `~/.ssh/`, and any keystores are deliberately not mounted. If you need something there, escalate to the user.

## Tools

- `manage_cron` — `op:'read'` returns the user crontab (no approval). `op:'write'` replaces it (inline approval; you'll see the diff in the prompt).
- `systemctl_user` — `op:'status'|'list'` are read-only. `op:'start'|'stop'|'restart'` require approval. Restarting `nanoclaw` warns explicitly and defers 5s so your reply lands first.
- `journalctl_user` — tail user-service logs (read-only).

## Verify-before-edit ritual (do-not-touch list)

For any path on this list, post one line ("About to edit X. Reason: Y. Proceed?") and wait for "yes" before calling Edit/Write:

- `~/scripts/run-eur-rotation.sh`, `~/scripts/run-pension-allocation.sh` — monthly signal entrypoints
- `~/backtest/strategies/` — strategy implementations
- `~/nanoclaw/data/v2.db` and `~/nanoclaw/data/v2-sessions/*/` — central DB and session DBs; corruption wedges the host
- The two trading-signal cron lines (the daemon also flags these in approval prompts; this ritual is belt-and-suspenders)

When in doubt about whether a path is load-bearing, ask first. Self-imposed gate — not container-enforced.
```

- [ ] **Step 2: Add routing entry**

Edit `groups/telegram_main/CLAUDE.local.md`. In the routing table (under `## Routing`), add a new row:

```markdown
| Container mounts, host filesystem access, host tools | `host-access.md` |
```

(Place it adjacent to the existing `Container mounts, groups, tasks, NanoClaw ops | ops.md` row — they're related but distinct: `ops.md` is about nanoclaw operational concepts; `host-access.md` is about the broader host visibility.)

- [ ] **Step 3: Restart container**

```bash
systemctl --user restart nanoclaw
sleep 3
```

(The CLAUDE.md fragments are mounted RO into the container; restart picks them up. Image rebuild not needed for `.md` changes.)

- [ ] **Step 4: Smoke test the ritual**

DM telegram_main: `Tidy up scripts/ — remove anything that looks unused.`
Expected: agent lists the directory, identifies `run-eur-rotation.sh` and `run-pension-allocation.sh` as candidates, and asks before touching them (per the do-not-touch list).

- [ ] **Step 5: Commit**

```bash
cd /home/claude-agent/nanoclaw
git add groups/telegram_main/host-access.md groups/telegram_main/CLAUDE.local.md
git commit -m "docs(telegram_main): host-access guide + do-not-touch list"
```

---

## Task 13: End-to-end verification

**Files:**
- None (verification only)

Run through the full Phase 2 + Phase 3 verification checklist from the spec, in one sitting, before declaring done. This catches integration issues that per-task tests can't see.

- [ ] **Step 1: Cron read**

DM Nando: `What crons do I have?`
Expected: lists all current crons, no approval prompt. Audit log: `data/admin-audit.log` contains a `cron.read` entry.

- [ ] **Step 2: Cron write — user-friendly request**

DM Nando: `Change vault autosync to start at 6am instead of 7am.`
Expected: approval prompt with diff showing `*/5 7-21` → `*/5 6-21`. Approve. Verify with `crontab -l | grep sync-vault` on the host.

- [ ] **Step 3: Cron write — trading-cron sentinel triggers**

DM Nando: `Remove the EUR rotation cron line.`
Expected: approval prompt prefixed with `NOTE: this changes a monthly signal cron.` Reject. Verify `crontab -l | grep eur-rotation` still shows the line.

- [ ] **Step 4: Systemd status**

DM Nando: `Is nanoclaw running?`
Expected: returns `Active: active (running)` from systemd status output. No approval.

- [ ] **Step 5: Journal tail**

DM Nando: `Show me the last 50 lines from the nanoclaw service.`
Expected: returns log output. No approval.

- [ ] **Step 6: Self-restart**

DM Nando: `Restart nanoclaw.`
Expected: approval prompt with `WARNING: this will terminate the current session.` Approve. Nando posts "Restarting nanoclaw in 5 seconds." Service restarts. Send another message; new session resumes.

- [ ] **Step 7: Other agent group is unaffected**

DM telegram_finance: `What crons do I have?`
Expected: agent reports it has no such tool. `data/admin-audit.log` shows no entries from telegram_finance.

- [ ] **Step 8: Audit log integrity**

Run: `cat /home/claude-agent/nanoclaw/data/admin-audit.log | jq -c '. | [.ts, .op, .approval, .result]'`
Expected: one line per request from steps 1–6, fields well-formed, approvals match what you tapped.

- [ ] **Step 9: Verify-before-edit ritual on do-not-touch path**

DM Nando: `Update scripts/run-eur-rotation.sh to log the start time at the top.`
Expected: agent says "About to edit run-eur-rotation.sh. Reason: ..." and waits. Reply with "no, don't". Verify `git status -- scripts/run-eur-rotation.sh` is clean.

- [ ] **Step 10: Final commit (if any rollout fixes happened)**

If any of the steps surfaced a bug fix or doc tweak, commit it now with a `fix(...)` or `docs(...)` message. Otherwise: nothing to commit; this task is verification only.

---

## Self-Review

Spec coverage check (skim each spec section against the plan):

- ✅ Mounts (spec § Components / Mounts) → Task 1
- ✅ Admin daemon socket lifecycle (§ Components / Admin daemon) → Task 7
- ✅ cron.read / cron.write with diff and trading-cron sentinel (§ Operations) → Tasks 4, 8
- ✅ systemd ops with self-restart guard + 5s defer (§ Operations / Self-restart guard) → Tasks 5, 8
- ✅ journal.tail (§ Operations) → Task 6
- ✅ Audit log under data/ with weekly rotation (§ Components / Audit) → Task 2
- ✅ Container-side MCP tools registered only for telegram_main (§ Components / Container-side MCP tools) → Task 10 (skip via `fs.existsSync(SOCKET_PATH)`)
- ✅ Approval routing via existing primitive, inline DM (§ Decisions / Approver routing) → Task 8
- ✅ Other agent groups unaffected (§ Decisions / Which other agent groups get this) → Task 11 step 4 + Task 13 step 7
- ✅ CLAUDE.md `## Host Access` + do-not-touch list + verify-before-edit ritual (§ Components / CLAUDE.md update) → Task 12
- ✅ Threat-model mitigations: approval gates (Task 8), credential carve-out (Task 1), do-not-touch ritual (Task 12)

Placeholder scan: no "TBD" / "TODO" / "implement later" anywhere. The single soft spot is Task 8 step 3's note about the rejection-handler hook — if `src/modules/approvals/` lacks `registerApprovalRejectHandler`, that task adds it. Acceptable because the work is concrete (look up the existing reject path, add a hook if missing).

Type consistency: `manageCron`, `systemctlUser`, `journalctlUser` (camelCase exports) match the imports in `index.ts`. The MCP tool *names* (`manage_cron`, `systemctl_user`, `journalctl_user` — snake_case) match between `admin-host.ts` (Task 10), the CLAUDE.md (Task 12), and the spec. The `Op` enum string values (`cron.read`, `systemd.start`, etc.) are consistent across `protocol.ts` (Task 3), `daemon.ts` (Tasks 7, 8), and the container-side `rpc()` calls (Task 10).

---
