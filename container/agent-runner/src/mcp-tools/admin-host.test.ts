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
