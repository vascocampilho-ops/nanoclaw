/**
 * Unit tests for the TUI agent resolver. Seeds an in-memory v2.db with
 * users, roles, dms, agent groups, and wirings, then drives `resolveAgent`
 * and `resolveOwnerSenderId` against it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveAgent, resolveOwnerSenderId } from './agent-resolve.js';

async function seedBase(): Promise<void> {
  const { initTestDb, runMigrations, createAgentGroup } = await import('../../src/db/index.js');
  const db = initTestDb();
  runMigrations(db);
  const now = new Date().toISOString();
  createAgentGroup({ id: 'ag-nando', name: 'Nando Personal', folder: 'nando', agent_provider: null, created_at: now });
  createAgentGroup({ id: 'ag-fitness', name: 'Fitness', folder: 'fitness', agent_provider: null, created_at: now });
  createAgentGroup({ id: 'ag-medical', name: 'Medical', folder: 'medical', agent_provider: null, created_at: now });
}

async function seedOwnerWithDmWiring(): Promise<void> {
  const { upsertUser } = await import('../../src/modules/permissions/db/users.js');
  const { grantRole } = await import('../../src/modules/permissions/db/user-roles.js');
  const { upsertUserDm } = await import('../../src/modules/permissions/db/user-dms.js');
  const { createMessagingGroup, createMessagingGroupAgent } = await import('../../src/db/messaging-groups.js');
  const now = new Date().toISOString();

  upsertUser({ id: 'telegram:42', kind: 'telegram', display_name: 'Vasco', created_at: now });
  grantRole({ user_id: 'telegram:42', role: 'owner', agent_group_id: null, granted_at: now, granted_by: null });
  createMessagingGroup({
    id: 'mg-tg-vasco',
    channel_type: 'telegram',
    platform_id: 'tg:42',
    name: 'Vasco DM',
    is_group: 0,
    unknown_sender_policy: 'public',
    created_at: now,
  });
  upsertUserDm({ user_id: 'telegram:42', channel_type: 'telegram', messaging_group_id: 'mg-tg-vasco', resolved_at: now });
  createMessagingGroupAgent({
    id: 'mga-tg-vasco-nando',
    messaging_group_id: 'mg-tg-vasco',
    agent_group_id: 'ag-nando',
    engage_mode: 'pattern',
    engage_pattern: '.',
    sender_scope: 'all',
    ignored_message_policy: 'drop',
    session_mode: 'shared',
    priority: 0,
    created_at: now,
  });
}

async function reset(): Promise<void> {
  const { closeDb } = await import('../../src/db/index.js');
  closeDb();
}

describe('resolveAgent', () => {
  beforeEach(seedBase);
  afterEach(reset);

  it('exact name match (case-insensitive)', () => {
    expect(resolveAgent('Fitness').id).toBe('ag-fitness');
    expect(resolveAgent('fitness').id).toBe('ag-fitness');
  });

  it('exact folder match', () => {
    expect(resolveAgent('medical').id).toBe('ag-medical');
  });

  it('partial unique match', () => {
    expect(resolveAgent('fit').id).toBe('ag-fitness');
    expect(resolveAgent('nan').id).toBe('ag-nando');
  });

  it('throws on ambiguous partial match with candidates listed', () => {
    // "a" is a substring of multiple folders/names
    expect(() => resolveAgent('a')).toThrow(/ambiguous|matches/i);
  });

  it('throws on unknown query', () => {
    expect(() => resolveAgent('xyz-no-such-agent')).toThrow(/not found|no match/i);
  });

  it('no query + owner with DM-wired agent → that agent', async () => {
    await seedOwnerWithDmWiring();
    expect(resolveAgent().id).toBe('ag-nando');
  });

  it('no query + owner with no DM → first alphabetical with WARN', async () => {
    // owner exists, but no user_dms row for them
    const { upsertUser } = await import('../../src/modules/permissions/db/users.js');
    const { grantRole } = await import('../../src/modules/permissions/db/user-roles.js');
    const now = new Date().toISOString();
    upsertUser({ id: 'telegram:99', kind: 'telegram', display_name: 'No DM Owner', created_at: now });
    grantRole({ user_id: 'telegram:99', role: 'owner', agent_group_id: null, granted_at: now, granted_by: null });

    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // ordering by name: Fitness, Medical, Nando Personal → ag-fitness
      expect(resolveAgent().id).toBe('ag-fitness');
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('no query + no owner → throws', () => {
    expect(() => resolveAgent()).toThrow(/no owner|owner/i);
  });
});

describe('resolveOwnerSenderId', () => {
  beforeEach(seedBase);
  afterEach(reset);

  it('returns the global owner user_id', async () => {
    await seedOwnerWithDmWiring();
    expect(resolveOwnerSenderId()).toBe('telegram:42');
  });

  it('throws when no owner is configured', () => {
    expect(() => resolveOwnerSenderId()).toThrow(/owner/i);
  });
});
