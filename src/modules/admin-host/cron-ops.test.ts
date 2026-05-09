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
    (spawnSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      status: 0,
      stderr: Buffer.from(''),
      stdout: Buffer.from(''),
    });
    writeCron('* * * * * echo hi\n');
    expect(spawnSync).toHaveBeenCalledWith('crontab', ['-'], expect.objectContaining({ input: '* * * * * echo hi\n' }));
  });

  it('throws when crontab - exits non-zero', () => {
    (spawnSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      status: 1,
      stderr: Buffer.from('bad cron'),
      stdout: Buffer.from(''),
    });
    expect(() => writeCron('garbage')).toThrow(/bad cron/);
  });
});
