// Stub for Phase 1 of the TUI port. Real openclaw routing splits a
// session key into agent + main + sub-thread parts using a multi-layer
// scheme. nanoclaw uses session IDs directly; the TUI treats keys as
// opaque strings, so identity functions and simple parsing suffice.
export interface ParsedAgentSessionKey {
  agentId: string;
  mainKey: string;
  rest?: string;
  subKey?: string;
}

export function normalizeAgentId(value: string | undefined | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeMainKey(value: string | undefined | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function buildAgentMainSessionKey(params: { agentId: string; mainKey: string }): string {
  const a = normalizeAgentId(params.agentId);
  const m = normalizeMainKey(params.mainKey);
  return a ? `${a}::${m}` : m;
}

export function parseAgentSessionKey(value: string | undefined | null): ParsedAgentSessionKey {
  const v = typeof value === 'string' ? value : '';
  const idx = v.indexOf('::');
  if (idx < 0) return { agentId: '', mainKey: v, rest: '' };
  const after = v.slice(idx + 2);
  const restIdx = after.indexOf('::');
  if (restIdx < 0) return { agentId: v.slice(0, idx), mainKey: after, rest: '' };
  return { agentId: v.slice(0, idx), mainKey: after.slice(0, restIdx), rest: after.slice(restIdx + 2) };
}
