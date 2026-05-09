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
  return unitName(unit) === 'nanoclaw.service';
}
