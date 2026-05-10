// Stub for Phase 1 of the TUI port. Real openclaw getRuntimeConfig
// reads ~/.openclaw/config.json and resolves overrides. nanoclaw has
// its own config sources; the TUI doesn't read any fields today, so
// an empty object satisfies the contract.
export type { OpenClawConfig } from './types.js';
import type { OpenClawConfig } from './types.js';

export function getRuntimeConfig(): OpenClawConfig {
  return {};
}
