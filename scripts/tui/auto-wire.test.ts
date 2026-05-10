/**
 * Unit tests for the TUI auto-wire helper. Spins up an in-memory v2.db via
 * `initTestDb` + `runMigrations`, then drives `ensureCliWiringForAgent`
 * against it.
 *
 * Why integration-shaped (real DB instead of mocked db-layer): the helper's
 * value is in the idempotent (mg-by-platform + mga-by-pair) lookups, not in
 * its caller-visible signature. A unit test with mocked DB methods would
 * pin shape but miss the duplicate-insert-on-rerun bug class that this
 * test catches.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureCliWiringForAgent } from './auto-wire.js';

async function seed(): Promise<void> {
  const { initTestDb, runMigrations, createAgentGroup } = await import('../../src/db/index.js');
  const db = initTestDb();
  runMigrations(db);
  const now = new Date().toISOString();
  createAgentGroup({ id: 'ag-1', name: 'Nando', folder: 'nando', agent_provider: null, created_at: now });
  createAgentGroup({ id: 'ag-2', name: 'Fitness', folder: 'fitness', agent_provider: null, created_at: now });
}

async function reset(): Promise<void> {
  const { closeDb } = await import('../../src/db/index.js');
  closeDb();
}

describe('ensureCliWiringForAgent', () => {
  beforeEach(seed);
  afterEach(reset);

  it('creates messaging group + wiring on first call', async () => {
    const { getAgentGroup } = await import('../../src/db/index.js');
    const ag = getAgentGroup('ag-1')!;
    const mg = ensureCliWiringForAgent(ag);

    expect(mg.channel_type).toBe('cli');
    expect(mg.platform_id).toBe('local-nando');
    expect(mg.name).toBe('CLI → Nando');

    const { getMessagingGroupAgentByPair, getMessagingGroupByPlatform } = await import(
      '../../src/db/messaging-groups.js'
    );
    expect(getMessagingGroupByPlatform('cli', 'local-nando')).toBeDefined();
    const mga = getMessagingGroupAgentByPair(mg.id, 'ag-1');
    expect(mga).toBeDefined();
    expect(mga!.engage_mode).toBe('pattern');
    expect(mga!.engage_pattern).toBe('.');
    expect(mga!.sender_scope).toBe('all');
    expect(mga!.session_mode).toBe('shared');
  });

  it('is idempotent: re-running returns the same mg without duplicates', async () => {
    const { getAgentGroup } = await import('../../src/db/index.js');
    const ag = getAgentGroup('ag-1')!;
    const first = ensureCliWiringForAgent(ag);
    const second = ensureCliWiringForAgent(ag);
    expect(second.id).toBe(first.id);

    const { getDb } = await import('../../src/db/index.js');
    const mgCount = (getDb().prepare('SELECT COUNT(*) AS n FROM messaging_groups WHERE platform_id = ?').get('local-nando') as { n: number }).n;
    const mgaCount = (getDb().prepare('SELECT COUNT(*) AS n FROM messaging_group_agents WHERE messaging_group_id = ?').get(first.id) as { n: number }).n;
    expect(mgCount).toBe(1);
    expect(mgaCount).toBe(1);
  });

  it('two different agent groups get two isolated wirings', async () => {
    const { getAgentGroup } = await import('../../src/db/index.js');
    const mgA = ensureCliWiringForAgent(getAgentGroup('ag-1')!);
    const mgB = ensureCliWiringForAgent(getAgentGroup('ag-2')!);
    expect(mgA.id).not.toBe(mgB.id);
    expect(mgA.platform_id).toBe('local-nando');
    expect(mgB.platform_id).toBe('local-fitness');
  });
});
