// Stub for Phase 1 of the TUI port. The real openclaw helper formats
// rich provider error envelopes (rate limits, invalid keys, etc.) with
// hints. For Phase 1 we just stringify.
export function formatRawAssistantErrorForUi(message: unknown): string {
  if (typeof message === 'string') return message;
  try {
    return JSON.stringify(message);
  } catch {
    return String(message);
  }
}
