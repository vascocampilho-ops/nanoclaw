import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { DATA_DIR } from '../../config.js';
import { getSession } from '../../db/sessions.js';
import { log } from '../../log.js';
import { requestApproval, registerApprovalHandler, registerApprovalRejectHandler } from '../approvals/primitive.js';
import type { ApprovalHandlerContext } from '../approvals/primitive.js';
import { appendAudit, type AuditEntry } from './audit.js';
import { readCron, writeCron, computeDiff, hasTradingCronChange } from './cron-ops.js';
import { systemdStatus, systemdList, systemdAction, isSelfRestart } from './systemd-ops.js';
import { journalTail } from './journal-ops.js';
import { parseRequest, type AdminRequest, type AdminResponse } from './protocol.js';

let server: net.Server | null = null;
let activeSocketPath: string | null = null;

export interface StartOptions {
  socketPath?: string;
  dataDir?: string;
}

// ── Pending write-op resolvers ──────────────────────────────────────────────
// Keyed by an admin-host-internal approval_id passed through requestApproval's
// payload. Allows the approval handler to write the final response.

interface PendingSlot {
  socketWrite: (line: string) => void;
  agent_group_id: string;
  start: number;
  op: AdminRequest['op'];
  args_summary: string;
  dataDir?: string;
}

const pending = new Map<string, PendingSlot>();

// ── Lifecycle ───────────────────────────────────────────────────────────────

export async function startAdminHost(opts: StartOptions = {}): Promise<void> {
  if (server) throw new Error('admin-host already started');
  const sockPath = opts.socketPath ?? path.join(opts.dataDir ?? DATA_DIR, 'admin', 'admin.sock');
  activeSocketPath = sockPath;

  // Container bind-mounts the parent directory (not the socket file) so Docker
  // can mkdir the destination cleanly — bind-mounting a socket onto a
  // non-existent dest fails because runc creates the dest as a directory.
  fs.mkdirSync(path.dirname(sockPath), { recursive: true });

  try {
    fs.unlinkSync(sockPath);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code !== 'ENOENT') log.warn('admin-host: failed to unlink stale socket', { err });
  }

  server = net.createServer((socket) => handleConnection(socket, opts));
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(sockPath, () => {
      try {
        fs.chmodSync(sockPath, 0o600);
      } catch (err) {
        log.warn('admin-host: chmod failed', { err });
      }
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
    try {
      fs.unlinkSync(activeSocketPath);
    } catch {
      /* swallow */
    }
    activeSocketPath = null;
  }
}

// ── Connection + line handling ──────────────────────────────────────────────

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

  if (isWriteOp(req.op)) {
    await dispatchWrite(req, socket, opts);
    return;
  }

  try {
    const result = await dispatchRead(req);
    const res: AdminResponse = { ok: true, request_id: req.request_id, result };
    socket.write(JSON.stringify(res) + '\n');
    auditAuto(req, 'ok', start, opts.dataDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const res: AdminResponse = { ok: false, request_id: req.request_id, error: msg };
    socket.write(JSON.stringify(res) + '\n');
    auditAuto(req, 'error', start, opts.dataDir, msg);
  }
}

// ── Read ops ────────────────────────────────────────────────────────────────

async function dispatchRead(req: AdminRequest): Promise<unknown> {
  switch (req.op) {
    case 'cron.read':
      return readCron();
    case 'systemd.status':
      return systemdStatus(req.args!.unit as string);
    case 'systemd.list':
      return systemdList();
    case 'journal.tail':
      return journalTail(req.args!.unit as string, (req.args!.lines as number | undefined) ?? 100);
    default:
      throw new Error(`${req.op}: not a read op`);
  }
}

function isWriteOp(op: AdminRequest['op']): boolean {
  return op === 'cron.write' || op === 'systemd.start' || op === 'systemd.stop' || op === 'systemd.restart';
}

// ── Write ops with approval routing ─────────────────────────────────────────

async function dispatchWrite(req: AdminRequest, socket: net.Socket, opts: StartOptions): Promise<void> {
  const session = getSession(req.session_id);
  if (!session) {
    socket.write(JSON.stringify({ ok: false, request_id: req.request_id, error: 'session not found' }) + '\n');
    return;
  }

  const internalId = `ah-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  pending.set(internalId, {
    socketWrite: (line) => socket.write(line),
    agent_group_id: session.agent_group_id,
    start: Date.now(),
    op: req.op,
    args_summary: summarize(req),
    dataDir: opts.dataDir,
  });

  socket.write(
    JSON.stringify({ ok: false, request_id: req.request_id, pending: true, approval_id: internalId }) + '\n',
  );

  const { title, question } = buildApprovalCard(req);
  await requestApproval({
    session,
    agentName: 'admin-host',
    action: `admin-host:${req.op}`,
    payload: { request_id: req.request_id, approval_id: internalId, args: req.args ?? {} },
    title,
    question,
  });
}

function buildApprovalCard(req: AdminRequest): { title: string; question: string } {
  if (req.op === 'cron.write') {
    const before = readCron();
    const after = req.args!.content as string;
    const diff = computeDiff(before, after);
    const prefix = hasTradingCronChange(before, after) ? 'NOTE: this changes a monthly signal cron.\n\n' : '';
    return { title: 'Approve cron change?', question: `${prefix}\`\`\`\n${diff}\n\`\`\`` };
  }
  if (req.op === 'systemd.restart' && isSelfRestart('restart', req.args!.unit as string)) {
    return {
      title: 'Approve nanoclaw self-restart?',
      question: `WARNING: this will terminate the current session.\n\nUnit: ${req.args!.unit}`,
    };
  }
  return { title: `Approve ${req.op}?`, question: `Unit: ${(req.args ?? {}).unit ?? '(none)'}` };
}

// ── Approval handlers (registered at module load) ────────────────────────────

registerApprovalHandler('admin-host:cron.write', async (ctx: ApprovalHandlerContext) => {
  const internalId = ctx.payload.approval_id as string;
  const requestId = ctx.payload.request_id as string;
  const args = ctx.payload.args as { content: string };
  const slot = pending.get(internalId);
  try {
    writeCron(args.content);
    slot?.socketWrite(JSON.stringify({ ok: true, request_id: requestId, result: 'applied' }) + '\n');
    auditApproval(slot, 'approved', ctx.userId);
    ctx.notify('cron.write applied.');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    slot?.socketWrite(JSON.stringify({ ok: false, request_id: requestId, error: msg }) + '\n');
    auditApproval(slot, 'failed', ctx.userId, msg);
    ctx.notify(`cron.write failed: ${msg}`);
  } finally {
    pending.delete(internalId);
  }
});

registerApprovalRejectHandler('admin-host:cron.write', async (ctx: ApprovalHandlerContext) => {
  const internalId = ctx.payload.approval_id as string;
  const requestId = ctx.payload.request_id as string;
  const slot = pending.get(internalId);
  slot?.socketWrite(JSON.stringify({ ok: false, request_id: requestId, error: 'rejected by admin' }) + '\n');
  auditApproval(slot, 'rejected', ctx.userId, 'rejected by admin');
  pending.delete(internalId);
});

(['start', 'stop', 'restart'] as const).forEach((action) => {
  const actionKey = `admin-host:systemd.${action}` as const;

  registerApprovalHandler(actionKey, async (ctx: ApprovalHandlerContext) => {
    const internalId = ctx.payload.approval_id as string;
    const requestId = ctx.payload.request_id as string;
    const args = ctx.payload.args as { unit: string };
    const slot = pending.get(internalId);
    try {
      if (action === 'restart' && isSelfRestart('restart', args.unit)) {
        slot?.socketWrite(
          JSON.stringify({ ok: true, request_id: requestId, result: 'restart scheduled in 5s' }) + '\n',
        );
        auditApproval(slot, 'approved', ctx.userId);
        ctx.notify('Restarting nanoclaw in 5 seconds.');
        setTimeout(() => systemdAction('restart', args.unit), 5000);
      } else {
        systemdAction(action, args.unit);
        slot?.socketWrite(JSON.stringify({ ok: true, request_id: requestId, result: 'applied' }) + '\n');
        auditApproval(slot, 'approved', ctx.userId);
        ctx.notify(`systemd.${action} ${args.unit} applied.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      slot?.socketWrite(JSON.stringify({ ok: false, request_id: requestId, error: msg }) + '\n');
      auditApproval(slot, 'failed', ctx.userId, msg);
      ctx.notify(`systemd.${action} failed: ${msg}`);
    } finally {
      pending.delete(internalId);
    }
  });

  registerApprovalRejectHandler(actionKey, async (ctx: ApprovalHandlerContext) => {
    const internalId = ctx.payload.approval_id as string;
    const requestId = ctx.payload.request_id as string;
    const slot = pending.get(internalId);
    slot?.socketWrite(JSON.stringify({ ok: false, request_id: requestId, error: 'rejected by admin' }) + '\n');
    auditApproval(slot, 'rejected', ctx.userId, 'rejected by admin');
    pending.delete(internalId);
  });
});

// ── Audit helpers ────────────────────────────────────────────────────────────

function auditAuto(req: AdminRequest, result: 'ok' | 'error', start: number, dataDir?: string, error?: string): void {
  appendAudit(
    {
      ts: new Date().toISOString(),
      agent_group_id: req.session_id,
      op: req.op,
      args_summary: summarize(req),
      approval: 'auto',
      approver: null,
      result,
      error,
      duration_ms: Date.now() - start,
    },
    { dataDir },
  );
}

function auditApproval(
  slot: PendingSlot | undefined,
  approval: AuditEntry['approval'],
  approver: string,
  error?: string,
): void {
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

function summarize(req: AdminRequest): string {
  if (req.op === 'cron.write' && req.args) return `${(req.args.content as string).split('\n').length} lines`;
  if (req.args && typeof req.args.unit === 'string') return req.args.unit;
  return '';
}
