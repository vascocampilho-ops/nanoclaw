// Stub for Phase 1 of the TUI port. Real openclaw resolveStateDir
// returns ~/.openclaw/state (or an XDG path). For nanoclaw the
// equivalent is ~/.nanoclaw/state — that's where tui-last-session
// will eventually persist.
import os from 'node:os';
import path from 'node:path';

export function resolveStateDir(...segments: string[]): string {
  return path.join(os.homedir(), '.nanoclaw', 'state', ...segments);
}
