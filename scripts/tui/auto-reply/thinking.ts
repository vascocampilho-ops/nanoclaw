// Stub for Phase 1 of the TUI port. Real openclaw helper enumerates
// per-provider/per-model thinking budgets (off/light/medium/deep). For
// the skeleton, /think is a no-op surface — return an empty list.
export function formatThinkingLevels(_provider?: string, _model?: string, _separator = '|'): string {
  return '';
}

export function listThinkingLevelLabels(_provider?: string, _model?: string): string[] {
  return [];
}
