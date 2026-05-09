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
    const r = parseRequest(
      JSON.stringify({
        op: 'cron.write',
        session_id: 's1',
        request_id: 'r1',
        args: { content: '* * * * * echo hi\n' },
      }),
    );
    expect(r.ok).toBe(true);
  });

  it('rejects cron.write without content', () => {
    const r = parseRequest(JSON.stringify({ op: 'cron.write', session_id: 's1', request_id: 'r1', args: {} }));
    expect(r.ok).toBe(false);
  });

  it('rejects journal.tail with non-integer lines', () => {
    const r = parseRequest(
      JSON.stringify({
        op: 'journal.tail',
        session_id: 's1',
        request_id: 'r1',
        args: { unit: 'nanoclaw', lines: 1.5 },
      }),
    );
    expect(r.ok).toBe(false);
  });

  it('accepts journal.tail at integer boundaries', () => {
    const a = parseRequest(
      JSON.stringify({ op: 'journal.tail', session_id: 's1', request_id: 'r1', args: { unit: 'nanoclaw', lines: 1 } }),
    );
    const b = parseRequest(
      JSON.stringify({
        op: 'journal.tail',
        session_id: 's1',
        request_id: 'r1',
        args: { unit: 'nanoclaw', lines: 1000 },
      }),
    );
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
  });

  it('rejects systemd.status with whitespace-only unit', () => {
    const r = parseRequest(
      JSON.stringify({ op: 'systemd.status', session_id: 's1', request_id: 'r1', args: { unit: '   ' } }),
    );
    expect(r.ok).toBe(false);
  });
});
