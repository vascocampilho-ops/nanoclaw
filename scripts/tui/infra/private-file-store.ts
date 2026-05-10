// Stub for Phase 1 of the TUI port. Real openclaw uses
// @openclaw/fs-safe/store (private-mode FileStore that fsyncs and
// chmod-0600s every write). For the skeleton we provide just enough
// of the interface that tui-last-session can persist a JSON blob.
import fs from 'node:fs';
import path from 'node:path';

export interface PrivateFileStore {
  read(rel: string): string | null;
  write(rel: string, contents: string): void;
  readJsonIfExists<T = unknown>(rel: string): T | null;
  writeJson(rel: string, value: unknown, options?: Record<string, unknown>): void;
}

export function privateFileStore(rootDir: string): PrivateFileStore {
  const read = (rel: string): string | null => {
    try {
      return fs.readFileSync(path.join(rootDir, rel), 'utf8');
    } catch {
      return null;
    }
  };
  const write = (rel: string, contents: string): void => {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents, { mode: 0o600 });
  };
  return {
    read,
    write,
    readJsonIfExists<T = unknown>(rel: string): T | null {
      const raw = read(rel);
      if (raw == null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    writeJson(rel: string, value: unknown, _options?: Record<string, unknown>): void {
      write(rel, JSON.stringify(value, null, 2));
    },
  };
}
