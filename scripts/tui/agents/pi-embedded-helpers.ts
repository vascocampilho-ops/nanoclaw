// Stub for Phase 1 of the TUI port. Real openclaw helper detects
// provider auth-error envelopes by message-text matching. The skeleton
// pattern-matches on common substrings — enough to flip the status
// indicator if a real auth error ever surfaces.
const AUTH_HINTS = ['401', '403', 'unauthorized', 'invalid api key', 'invalid_api_key', 'auth'];

export function isAuthErrorMessage(message: unknown): boolean {
  const text = typeof message === 'string' ? message.toLowerCase() : '';
  return AUTH_HINTS.some((h) => text.includes(h));
}
