// Stub for Phase 1 of the TUI port. Real openclaw OpenClawConfig is the
// runtime config shape (provider, model, system prompt, mcp servers, etc.).
// The TUI uses it as opaque context; nothing in this skeleton reads any
// fields, so an open object is enough.
export interface OpenClawConfig {
  [key: string]: unknown;
}
