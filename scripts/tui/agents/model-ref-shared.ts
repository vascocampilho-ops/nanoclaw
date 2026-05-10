// Stub for Phase 1 of the TUI port. Real openclaw helper canonicalizes
// "<provider>/<model>" identifiers across configs. The TUI uses this
// only to dedupe model lists in the picker; concatenation is enough.
export function modelKey(provider: string, model: string): string {
  return `${provider}/${model}`;
}
