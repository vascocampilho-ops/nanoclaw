// Stub for Phase 1 of the TUI port. Real openclaw helper enumerates
// per-provider/per-model thinking budgets (off/light/medium/deep). For
// the skeleton, /think is a no-op surface — return an empty list.
export function formatThinkingLevels(_provider?: string, _model?: string, _separator = '|'): string {
  return '';
}

export function listThinkingLevelLabels(_provider?: string, _model?: string): string[] {
  return [];
}

export type ResponseUsageMode = 'compact' | 'verbose' | 'off' | 'tokens';

export function normalizeUsageDisplay(raw?: string | null): string | undefined {
  if (raw == null) return undefined;
  const v = String(raw).trim().toLowerCase();
  if (v === 'compact' || v === 'verbose' || v === 'off' || v === 'tokens') return v;
  return undefined;
}

export function resolveResponseUsageMode(raw?: string | null): ResponseUsageMode {
  const v = normalizeUsageDisplay(raw);
  return (v as ResponseUsageMode | undefined) ?? 'compact';
}
