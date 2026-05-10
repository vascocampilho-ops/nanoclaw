// Stub for Phase 1 of the TUI port. Re-exports from routing/session-key
// — openclaw has parallel implementations across two paths; consolidating
// here keeps both call sites pointed at the same parser.
export { parseAgentSessionKey } from '../routing/session-key.js';
export type { ParsedAgentSessionKey } from '../routing/session-key.js';
