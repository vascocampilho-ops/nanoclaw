// Stub for Phase 1 of the TUI port. The real openclaw gateway protocol is
// 1100+ lines covering the full session-management RPC; only the session
// types are referenced by tui-backend.ts at this point. Replace with the
// real shapes (or a slimmed equivalent against nanoclaw's session model)
// when listSessions/patchSession are wired for real.
export interface SessionsListParams {
  agentGroupId?: string;
  limit?: number;
}

export interface SessionsPatchParams {
  sessionId: string;
  updates: Record<string, unknown>;
}

export interface SessionsPatchResult {
  ok: boolean;
  sessionId: string;
}
