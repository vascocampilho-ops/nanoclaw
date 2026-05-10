// Stub for Phase 1 of the TUI port. Real openclaw helpers resolve agent
// IDs from workspace paths and config-defaults; nanoclaw's agents map
// 1:1 to agent groups and the wrapper picks the active one before
// boot, so the TUI can fall back to the empty string.
import type { OpenClawConfig } from '../config/types.js';

export function resolveAgentIdByWorkspacePath(_cfg: OpenClawConfig, _workspacePath: string): string {
  return '';
}

export function resolveDefaultAgentId(_cfg: OpenClawConfig): string {
  return '';
}
