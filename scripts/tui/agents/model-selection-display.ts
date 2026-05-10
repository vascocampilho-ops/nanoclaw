// Stub for Phase 1 of the TUI port. Real openclaw helper resolves the
// effective display name for a session's model + thinking config.
// The skeleton just echoes the raw fields.
export interface SessionInfoModelSelectionParams {
  sessionInfo?: {
    model?: string | null;
    modelProvider?: string | null;
    displayName?: string | null;
  } | null;
  agentId?: string;
  cfg?: unknown;
  currentProvider?: string | null;
  [key: string]: unknown;
}

export interface SessionInfoModelSelectionResult {
  ref: string | undefined;
  name: string | undefined;
  model: string | undefined;
  modelProvider: string | undefined;
  [key: string]: unknown;
}

export function resolveSessionInfoModelSelection(
  params: SessionInfoModelSelectionParams,
): SessionInfoModelSelectionResult {
  const info = params.sessionInfo ?? null;
  const ref = info?.model ?? undefined;
  const name = info?.displayName ?? info?.model ?? undefined;
  return {
    ref: ref ?? undefined,
    name: name ?? undefined,
    model: info?.model ?? undefined,
    modelProvider: info?.modelProvider ?? undefined,
  };
}
