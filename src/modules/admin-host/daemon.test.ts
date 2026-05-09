import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';

vi.mock('../../db/sessions.js', () => ({
  getSession: vi.fn(),
}));

vi.mock('../approvals/primitive.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../approvals/primitive.js')>();
  return {
    ...actual,
    requestApproval: vi.fn(async (opts: { action: string; session: unknown; payload: Record<string, unknown> }) => {
      const handler = actual.getApprovalHandler(opts.action);
      if (handler) {
        await handler({ session: opts.session as never, payload: opts.payload, userId: 'test-admin', notify: vi.fn() });
      }
    }),
  };
});

vi.mock('./cron-ops.js', () => ({
  readCron: vi.fn().mockReturnValue(''),
  writeCron: vi.fn(),
  computeDiff: vi.fn().mockReturnValue('+ * * * * echo hi'),
  hasTradingCronChange: vi.fn().mockReturnValue(false),
}));

import { getSession } from '../../db/sessions.js';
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
        try {
          resolve(JSON.parse(line));
        } catch (e) {
          reject(e);
        }
        c.end();
      }
    });
    c.on('error', reject);
    c.write(JSON.stringify(req) + '\n');
  });
}

const fakeSession = { id: 's1', agent_group_id: 'ag-test', messaging_group_id: null } as never;

describe('admin-host daemon', () => {
  it('rejects malformed JSON', async () => {
    const res = await new Promise<string>((resolve, reject) => {
      const c = net.createConnection(sockPath);
      let buf = '';
      c.on('data', (d) => {
        buf += d.toString('utf8');
        if (buf.includes('\n')) {
          resolve(buf);
          c.end();
        }
      });
      c.on('error', reject);
      c.write('not json\n');
    });
    expect(res).toContain('"ok":false');
    expect(res).toContain('invalid JSON');
  });

  it('rejects unknown op', async () => {
    const res = (await rpc({ op: 'cron.delete', session_id: 's1', request_id: 'r1' })) as {
      ok: boolean;
      error: string;
    };
    expect(res.ok).toBe(false);
    expect(res.error).toContain('unknown op');
  });
});

describe('admin-host daemon — write ops', () => {
  it('cron.write returns pending then resolves on approval', async () => {
    (getSession as ReturnType<typeof vi.fn>).mockReturnValue(fakeSession);

    const c = net.createConnection(sockPath);
    const messages: string[] = [];
    let buf = '';
    c.on('data', (d) => {
      buf += d.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        messages.push(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    });
    c.write(
      JSON.stringify({
        op: 'cron.write',
        session_id: 's1',
        request_id: 'r1',
        args: { content: '* * * * * echo hi\n' },
      }) + '\n',
    );

    await new Promise((r) => setTimeout(r, 150));
    c.end();

    expect(messages.length).toBeGreaterThanOrEqual(2);
    expect(messages[0]).toContain('"pending":true');
    expect(messages[1]).toContain('"ok":true');
  });

  it('returns session-not-found error for unknown session', async () => {
    (getSession as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
    const res = (await rpc({ op: 'cron.write', session_id: 'bad', request_id: 'r2', args: { content: 'x\n' } })) as {
      ok: boolean;
      error: string;
    };
    expect(res.ok).toBe(false);
    expect(res.error).toContain('session not found');
  });
});
