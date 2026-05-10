// Stub for Phase 1 of the TUI port. Real openclaw helper toggles
// per-subsystem console suppression so the TUI doesn't spam its
// chat log with debug output. The TUI calls it on boot to silence
// noisy subsystems; for the skeleton we accept the args and drop them.
export function setConsoleSubsystemFilter(_filters?: string[] | null): void {
  // intentionally empty
}
