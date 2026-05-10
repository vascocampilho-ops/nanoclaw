// Stub for Phase 1 of the TUI port. The real openclaw helper strips the
// `[from X at Y]` style metadata prefixes that the auto-reply pipeline
// adds to inbound messages. nanoclaw doesn't add those today, so the
// identity function is correct for this port — revisit if we ever wire
// the same prefixing here.
export function stripLeadingInboundMetadata(text: string): string {
  return text;
}
