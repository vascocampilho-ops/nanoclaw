// Verbatim port from openclaw — small enough to bring as-is.
// Adapted from openclaw/openclaw (MIT). Original: src/auto-reply/group-activation.ts
export type GroupActivationMode = 'mention' | 'always';

export function normalizeGroupActivation(raw?: string | null): GroupActivationMode | undefined {
  if (raw == null) return undefined;
  const v = String(raw).trim().toLowerCase();
  if (v === 'mention' || v === 'always') return v;
  return undefined;
}
