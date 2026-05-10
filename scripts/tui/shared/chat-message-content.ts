// Stub for Phase 1 of the TUI port. The real openclaw helper extracts
// visible text from a complex assistant-message record (text + tool_use
// blocks etc.). For Phase 1 the formatter just needs *something* — we
// pull the first string-shaped field we can find.
export function extractAssistantVisibleText(record: unknown): string | null {
  if (typeof record === 'string') return record;
  if (record && typeof record === 'object') {
    const r = record as Record<string, unknown>;
    if (typeof r.text === 'string') return r.text;
    if (typeof r.content === 'string') return r.content;
  }
  return null;
}
