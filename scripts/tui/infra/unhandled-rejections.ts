// Stub for Phase 1 of the TUI port. Real openclaw helper attaches a
// process-wide uncaught-exception handler with structured logging and
// a panic dump. The TUI calls it on boot; a no-op suffices — Node's
// default crash semantics are fine for the skeleton. The returned
// handle exposes detach() so callers can unregister on shutdown.
export type UncaughtExceptionHandler = (err: unknown) => void;

export interface UncaughtExceptionRegistration {
  (): void;
  detach(): void;
}

export function registerUncaughtExceptionHandler(_handler: UncaughtExceptionHandler): UncaughtExceptionRegistration {
  const fn = (() => {}) as UncaughtExceptionRegistration;
  fn.detach = () => {};
  return fn;
}
