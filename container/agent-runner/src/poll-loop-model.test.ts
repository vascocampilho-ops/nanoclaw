/**
 * Tests for the model-resolution precedence used by the poll loop:
 *   per-message hashtag (model_override on the row) > sticky session
 *   preference (session_preferences.model) > undefined.
 *
 * Auto-escalate / provider default live below this resolver and are
 * exercised separately (poll-loop.test.ts integration cases).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { closeSessionDb, getInboundDb, initTestSessionDb } from './db/connection.js';
import type { MessageInRow } from './db/messages-in.js';
import { resolveStickyModel } from './poll-loop.js';

beforeEach(() => {
  initTestSessionDb();
});

afterEach(() => {
  closeSessionDb();
});

function row(id: string, modelOverride: string | null = null): MessageInRow {
  return {
    id,
    seq: null,
    kind: 'chat',
    timestamp: '2026-04-26T00:00:00Z',
    status: 'pending',
    process_after: null,
    recurrence: null,
    tries: 0,
    trigger: 1,
    platform_id: null,
    channel_type: null,
    thread_id: null,
    content: '{}',
    model_override: modelOverride,
  };
}

function setStickyModel(model: string): void {
  getInboundDb()
    .prepare(
      "INSERT INTO session_preferences (key, value, updated_at) VALUES ('model', ?, datetime('now'))",
    )
    .run(model);
}

describe('resolveStickyModel (poll-loop precedence)', () => {
  it('returns undefined when nothing is set', () => {
    expect(resolveStickyModel([row('a')])).toBeUndefined();
  });

  it('returns the hashtag override when present', () => {
    expect(resolveStickyModel([row('a', 'claude-opus-4-7')])).toBe('claude-opus-4-7');
  });

  it('returns the last non-null hashtag override when multiple are present', () => {
    expect(
      resolveStickyModel([
        row('a', 'claude-haiku-4-5'),
        row('b', null),
        row('c', 'claude-sonnet-4-6'),
      ]),
    ).toBe('claude-sonnet-4-6');
  });

  it('falls back to the sticky preference when no hashtag is set', () => {
    setStickyModel('claude-sonnet-4-6');
    expect(resolveStickyModel([row('a')])).toBe('claude-sonnet-4-6');
  });

  it('hashtag override beats sticky preference', () => {
    setStickyModel('claude-sonnet-4-6');
    expect(resolveStickyModel([row('a', 'claude-opus-4-7')])).toBe('claude-opus-4-7');
  });

  it('returns undefined on legacy DBs without session_preferences', () => {
    getInboundDb().exec('DROP TABLE session_preferences');
    expect(resolveStickyModel([row('a')])).toBeUndefined();
  });
});
