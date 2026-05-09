import { describe, it, expect, vi } from 'vitest';

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(),
}));

import { execFileSync } from 'node:child_process';
import { systemdStatus, systemdList, systemdAction, isSelfRestart } from './systemd-ops.js';

describe('systemdStatus', () => {
  it('returns status output for a unit', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(
      Buffer.from('● nanoclaw.service - NanoClaw\n   Active: active (running)\n'),
    );
    const out = systemdStatus('nanoclaw');
    expect(out).toContain('Active: active');
    expect(execFileSync).toHaveBeenCalledWith(
      'systemctl',
      ['--user', 'status', 'nanoclaw', '--no-pager'],
      expect.any(Object),
    );
  });
});

describe('systemdList', () => {
  it('returns list-units output', () => {
    (execFileSync as unknown as ReturnType<typeof vi.fn>).mockReturnValue(
      Buffer.from('UNIT  LOAD   ACTIVE  SUB    DESCRIPTION\nnanoclaw.service loaded active running NanoClaw\n'),
    );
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
