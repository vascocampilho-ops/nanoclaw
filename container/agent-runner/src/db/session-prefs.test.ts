import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { closeSessionDb, getInboundDb, initTestSessionDb } from './connection.js';
import { getSessionPreference } from './session-prefs.js';

beforeEach(() => {
  initTestSessionDb();
});

afterEach(() => {
  closeSessionDb();
});

describe('getSessionPreference', () => {
  it('returns undefined when the table is empty', () => {
    expect(getSessionPreference('model')).toBeUndefined();
  });

  it('returns the value for a stored key', () => {
    getInboundDb()
      .prepare(
        "INSERT INTO session_preferences (key, value, updated_at) VALUES (?, ?, datetime('now'))",
      )
      .run('model', 'claude-sonnet-4-6');
    expect(getSessionPreference('model')).toBe('claude-sonnet-4-6');
  });

  it('returns undefined when the table does not exist (legacy DB)', () => {
    // Drop the table to simulate a legacy session DB the host migration hasn't
    // touched yet. The container must not crash — it should treat the
    // preference as unset.
    getInboundDb().exec('DROP TABLE session_preferences');
    expect(getSessionPreference('model')).toBeUndefined();
  });
});
