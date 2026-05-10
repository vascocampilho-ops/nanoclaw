// Stub for Phase 1 of the TUI port. Real openclaw enumerates the chat
// slash-commands the gateway accepts. nanoclaw has its own set (defined
// in the router and command-gate); the TUI will eventually source these
// from a listCommands RPC. For the skeleton we return a stable minimum.
import type { OpenClawConfig } from '../config/types.js';

export interface ChatCommand {
  name: string;
  description: string;
  textAliases: string[];
  key: string;
}

const BASELINE: ChatCommand[] = [
  { name: '/clear', key: 'clear', textAliases: ['/clear'], description: 'Reset the current session' },
  { name: '/newsession', key: 'newsession', textAliases: ['/newsession'], description: 'Start a fresh session' },
  { name: '/model', key: 'model', textAliases: ['/model'], description: 'Switch model for this session' },
];

export function listChatCommands(): ChatCommand[] {
  return [...BASELINE];
}

export function listChatCommandsForConfig(_cfg: OpenClawConfig): ChatCommand[] {
  return [...BASELINE];
}
