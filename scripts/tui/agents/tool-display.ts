// Stub for Phase 1 of the TUI port. The real openclaw helper resolves a
// per-tool display config (icon, color, formatter for the args/result).
// For the skeleton we just echo the tool name.
export interface ToolDisplay {
  label: string;
  detail: string | null;
  emoji?: string;
}

export function resolveToolDisplay(input: { name: string; args?: unknown }): ToolDisplay {
  return { label: input.name, detail: null };
}

export function formatToolDetail(display: ToolDisplay): string | null {
  return display.detail;
}
