// Stub for Phase 1 of the TUI port. Real openclaw OpenClawConfig is the
// runtime config shape (provider, model, system prompt, mcp servers, etc.).
// The TUI walks nested fields like config.session.scope; for the skeleton
// the index signature returns `any` so consumer code compiles without
// us porting the full nested shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface OpenClawConfig {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}
