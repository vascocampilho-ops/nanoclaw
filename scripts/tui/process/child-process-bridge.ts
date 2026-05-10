// Stub for Phase 1 of the TUI port. Real openclaw helper bridges
// stdout/stderr of a spawned child process into the TUI chat log.
// nanoclaw doesn't run child processes from inside the TUI today;
// the no-op accepts the args and ignores them.
import type { ChildProcess } from 'node:child_process';

export interface ChildProcessBridgeOptions {
  prefix?: string;
  onLine?: (line: string) => void;
}

export interface ChildProcessBridgeHandle {
  detach(): void;
}

export function attachChildProcessBridge(_child: ChildProcess, _opts?: ChildProcessBridgeOptions): ChildProcessBridgeHandle {
  return { detach: () => {} };
}
