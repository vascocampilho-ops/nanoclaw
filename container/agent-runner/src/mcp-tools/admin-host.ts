import fs from 'node:fs';
import net from 'node:net';

import { registerTools } from './server.js';
import type { McpToolDefinition } from './types.js';

const SOCKET_PATH = '/workspace/extra/admin/admin.sock';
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
    const timer = setTimeout(() => { c.destroy(); reject(new Error('admin.sock timeout')); }, timeoutMs);
    c.on('data', (d) => {
      buf += d.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        const msg = JSON.parse(line) as RpcResponse;
        // pending ACK: keep waiting for the final response
        if (!('pending' in msg && msg.pending)) {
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
function err(text: string) { return { content: [{ type: 'text' as const, text: `Error: ${text}` }], isError: true as const }; }

export const manageCron: McpToolDefinition = {
  tool: {
    name: 'manage_cron',
    description: "Read or replace your user crontab. op='read' returns current contents (no approval). op='write' replaces the entire crontab with `content` and requires inline admin approval. Use Edit-style precision: read first, modify, write back.",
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
      return err(res.error);
    }
    const content = args.content as string | undefined;
    if (typeof content !== 'string') return err("op='write' requires `content`");
    const res = await rpc(SOCKET_PATH, { op: 'cron.write', session_id: SESSION_ID, request_id: genId(), args: { content } });
    if (res.ok) return ok('Crontab updated.');
    return err(res.error);
  },
};

export const systemctlUser: McpToolDefinition = {
  tool: {
    name: 'systemctl_user',
    description: "Manage user-level systemd services. op='status'|'list' are read-only. op='start'|'stop'|'restart' require inline admin approval. Restarting `nanoclaw` warns explicitly and defers 5s so this message lands first.",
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
    const daemonOp = op === 'list' ? 'systemd.list' : `systemd.${op}`;
    const res = await rpc(SOCKET_PATH, { op: daemonOp, session_id: SESSION_ID, request_id: genId(), args: op === 'list' ? {} : { unit } });
    if (res.ok) return ok(typeof res.result === 'string' ? res.result : JSON.stringify(res.result));
    return err(res.error);
  },
};

export const journalctlUser: McpToolDefinition = {
  tool: {
    name: 'journalctl_user',
    description: 'Tail logs from a user-level systemd service. Read-only.',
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
    return err(res.error);
  },
};

// Skip registration if the socket isn't mounted in this container
// (any agent group other than telegram_main).
if (fs.existsSync(SOCKET_PATH)) {
  registerTools([manageCron, systemctlUser, journalctlUser]);
}
