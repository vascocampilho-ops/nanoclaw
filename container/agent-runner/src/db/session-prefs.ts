/**
 * Read-only access to host-written session preferences.
 *
 * Lives in inbound.db (host writes, container reads). Currently used for
 * the sticky `/model <name>` setting.
 */
import { getInboundDb } from './connection.js';

// Must match `src/model-routing.ts:MODEL_PREF_KEY` — host writes, container
// reads, no shared module across the Node/Bun boundary.
export const MODEL_PREF_KEY = 'model';

export function getSessionPreference(key: string): string | undefined {
  try {
    const row = getInboundDb()
      .prepare('SELECT value FROM session_preferences WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value;
  } catch (err) {
    // Legacy session DBs created before the host migration ran lack the
    // table — treat as "no preference set". Anything else is a real bug.
    if (err instanceof Error && /no such table: session_preferences/.test(err.message)) {
      return undefined;
    }
    throw err;
  }
}
