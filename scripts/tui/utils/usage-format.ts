// Stub for Phase 1 of the TUI port. Port the real openclaw helper from
// src/utils/usage-format.ts in a later phase if richer formatting is needed.
export function formatTokenCount(n: number | undefined | null): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?';
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
