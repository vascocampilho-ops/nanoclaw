// Stub for Phase 1 of the TUI port. Real openclaw protocol types are
// 1100+ lines covering session-management, model selection, telemetry.
// The TUI references a subset; everything is widened with index
// signatures so consumer code compiles without us porting the full
// shapes. Tighten in Phase 2 if a real wire schema lands here.
export interface SessionsListParams {
  agentGroupId?: string;
  limit?: number;
  activeMinutes?: number;
  search?: string;
  [key: string]: unknown;
}

export interface SessionsPatchParams {
  sessionId?: string;
  key?: string;
  updates?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface SessionsPatchResult {
  ok: boolean;
  sessionId?: string;
  key?: string;
  entry?: Record<string, unknown>;
  resolved?: Record<string, unknown>;
  [key: string]: unknown;
}
