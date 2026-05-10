// Stub for Phase 1 of the TUI port. Real openclaw helper unwraps cause
// chains and AggregateError. For the skeleton, .message or stringify is
// enough — the worst case is a slightly less informative status line.
export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
