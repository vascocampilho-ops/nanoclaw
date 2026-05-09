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
    expect(execFileSync).toHaveBeenCalledWith(
      'journalctl',
      ['--user', '-u', 'nanoclaw', '-n', '50', '--no-pager'],
      expect.any(Object),
    );
  });

  it('defaults to 100 lines when omitted', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(Buffer.from(''));
    journalTail('foo');
    expect(execFileSync).toHaveBeenCalledWith(
      'journalctl',
      ['--user', '-u', 'foo', '-n', '100', '--no-pager'],
      expect.any(Object),
    );
  });
});
