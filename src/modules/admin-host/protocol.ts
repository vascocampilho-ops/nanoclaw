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

// Keep in sync with Op union above — adding to Op without OPS causes silent rejection.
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

export type ParseResult = { ok: true; value: AdminRequest } | { ok: false; error: string };

export function parseRequest(line: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'request must be an object' };
  const obj = raw as Record<string, unknown>;
  if (typeof obj.op !== 'string' || !OPS.has(obj.op as Op))
    return { ok: false, error: `unknown op: ${String(obj.op)}` };
  if (typeof obj.session_id !== 'string' || obj.session_id.length === 0)
    return { ok: false, error: 'session_id required' };
  if (typeof obj.request_id !== 'string' || obj.request_id.length === 0)
    return { ok: false, error: 'request_id required' };
  const args = obj.args && typeof obj.args === 'object' ? (obj.args as Record<string, unknown>) : {};

  switch (obj.op as Op) {
    case 'cron.write':
      if (typeof args.content !== 'string') return { ok: false, error: 'cron.write requires args.content (string)' };
      break;
    case 'systemd.status':
    case 'systemd.start':
    case 'systemd.stop':
    case 'systemd.restart':
      if (typeof args.unit !== 'string' || args.unit.trim().length === 0)
        return { ok: false, error: `${obj.op} requires args.unit (non-blank string)` };
      break;
    case 'journal.tail':
      if (typeof args.unit !== 'string' || args.unit.trim().length === 0)
        return { ok: false, error: 'journal.tail requires args.unit' };
      if (
        args.lines !== undefined &&
        (typeof args.lines !== 'number' || !Number.isInteger(args.lines) || args.lines < 1 || args.lines > 1000)
      ) {
        return { ok: false, error: 'journal.tail args.lines must be an integer 1..1000' };
      }
      break;
    case 'cron.read':
    case 'systemd.list':
      break;
  }

  return { ok: true, value: { op: obj.op as Op, session_id: obj.session_id, request_id: obj.request_id, args } };
}
