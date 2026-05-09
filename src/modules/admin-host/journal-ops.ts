import { execFileSync } from 'node:child_process';

export function journalTail(unit: string, lines = 100): string {
  return execFileSync('journalctl', ['--user', '-u', unit, '-n', String(lines), '--no-pager'], {
    encoding: 'buffer',
  }).toString('utf8');
}
