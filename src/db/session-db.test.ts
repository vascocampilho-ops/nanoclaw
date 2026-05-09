/**
 * Tests for core per-session messages_in schema maintenance.
 *
 * Task-specific DB tests (insertTask, cancel/pause/resume, updateTask,
 * insertRecurrence) live in `src/modules/scheduling/db.test.ts` with the
 * rest of the scheduling module.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, afterEach } from 'vitest';

import {
  ensureSchema,
  getInboundSourceSessionId,
  migrateMessagesInTable,
  setSessionPreference,
  getSessionPreference,
  clearSessionPreference,
  migrateSessionPreferencesTable,
} from './session-db.js';

const TEST_DIR = '/tmp/nanoclaw-session-db-test';
const DB_PATH = path.join(TEST_DIR, 'inbound.db');

afterEach(() => {
  if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
});

describe('migrateMessagesInTable', () => {
  it('backfills series_id = id on legacy rows and is idempotent', () => {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });

    // Build a legacy inbound.db WITHOUT series_id to simulate a pre-fix install.
    const db = new Database(DB_PATH);
    db.exec(`
      CREATE TABLE messages_in (
        id             TEXT PRIMARY KEY,
        seq            INTEGER UNIQUE,
        kind           TEXT NOT NULL,
        timestamp      TEXT NOT NULL,
        status         TEXT DEFAULT 'pending',
        process_after  TEXT,
        recurrence     TEXT,
        tries          INTEGER DEFAULT 0,
        platform_id    TEXT,
        channel_type   TEXT,
        thread_id      TEXT,
        content        TEXT NOT NULL
      );
    `);
    db.prepare(
      "INSERT INTO messages_in (id, seq, kind, timestamp, status, content) VALUES (?, ?, 'task', datetime('now'), 'pending', '{}')",
    ).run('legacy-1', 2);

    migrateMessagesInTable(db);
    migrateMessagesInTable(db); // idempotent

    const row = db.prepare('SELECT series_id FROM messages_in WHERE id = ?').get('legacy-1') as {
      series_id: string;
    };
    expect(row.series_id).toBe('legacy-1');
    db.close();
  });

  it('adds source_session_id on a legacy DB, leaves existing rows NULL, is idempotent', () => {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });

    const db = new Database(DB_PATH);
    db.exec(`
      CREATE TABLE messages_in (
        id             TEXT PRIMARY KEY,
        seq            INTEGER UNIQUE,
        kind           TEXT NOT NULL,
        timestamp      TEXT NOT NULL,
        status         TEXT DEFAULT 'pending',
        process_after  TEXT,
        recurrence     TEXT,
        tries          INTEGER DEFAULT 0,
        platform_id    TEXT,
        channel_type   TEXT,
        thread_id      TEXT,
        content        TEXT NOT NULL
      );
    `);
    db.prepare(
      "INSERT INTO messages_in (id, seq, kind, timestamp, status, content) VALUES (?, ?, 'chat', datetime('now'), 'pending', '{}')",
    ).run('legacy-2', 2);

    migrateMessagesInTable(db);
    migrateMessagesInTable(db); // idempotent

    const cols = (db.prepare("PRAGMA table_info('messages_in')").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('source_session_id');

    expect(getInboundSourceSessionId(db, 'legacy-2')).toBeNull();
    expect(getInboundSourceSessionId(db, 'does-not-exist')).toBeNull();
    db.close();
  });
});

describe('session_preferences helpers', () => {
  function freshInboundDb(): Database.Database {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });
    ensureSchema(DB_PATH, 'inbound');
    return new Database(DB_PATH);
  }

  it('returns undefined when no preference is set', () => {
    const db = freshInboundDb();
    expect(getSessionPreference(db, 'model')).toBeUndefined();
    db.close();
  });

  it('round-trips a value via set/get', () => {
    const db = freshInboundDb();
    setSessionPreference(db, 'model', 'claude-sonnet-4-6');
    expect(getSessionPreference(db, 'model')).toBe('claude-sonnet-4-6');
    db.close();
  });

  it('overwrites a value on repeated set', () => {
    const db = freshInboundDb();
    setSessionPreference(db, 'model', 'claude-haiku-4-5');
    setSessionPreference(db, 'model', 'claude-opus-4-7');
    expect(getSessionPreference(db, 'model')).toBe('claude-opus-4-7');
    db.close();
  });

  it('clears a value', () => {
    const db = freshInboundDb();
    setSessionPreference(db, 'model', 'claude-sonnet-4-6');
    clearSessionPreference(db, 'model');
    expect(getSessionPreference(db, 'model')).toBeUndefined();
    db.close();
  });

  it('migrateSessionPreferencesTable adds the table to legacy DBs', () => {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });
    const db = new Database(DB_PATH);
    // Legacy inbound.db without session_preferences.
    db.exec(`CREATE TABLE messages_in (id TEXT PRIMARY KEY, content TEXT NOT NULL);`);

    migrateSessionPreferencesTable(db);
    migrateSessionPreferencesTable(db); // idempotent

    setSessionPreference(db, 'model', 'claude-sonnet-4-6');
    expect(getSessionPreference(db, 'model')).toBe('claude-sonnet-4-6');
    db.close();
  });
});
