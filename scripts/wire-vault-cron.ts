/**
 * One-time wiring script for the vault-watcher rebuild (Task 8).
 *
 * PURPOSE
 *   Wire the cron-driven `cli:vault-cron` bot user + messaging group to the
 *   existing "Vault Nightly Processor" agent group (ag-dd6c3e869f79) so the
 *   run-vault-nightly.sh / run-vault-weekly.sh / run-vault-scan.sh cron
 *   wrappers can drop commands into the NanoClaw router via the CLI socket.
 *   Then delete two unused orphan agent groups that are leftovers from an
 *   earlier vault pipeline design.
 *
 * IDEMPOTENCY
 *   Safe to re-run. Every creation step checks for existence first; the
 *   delete step is a no-op if the orphan agent groups are already gone.
 *   Migrations are safe no-ops when already applied.
 *
 * WHAT IT CREATES
 *   - user           cli:vault-cron (kind=bot, display_name="Vault Cron")
 *   - user_roles     cli:vault-cron → owner scoped to ag-dd6c3e869f79
 *   - messaging_grp  channel_type=cli, platform_id=vault-cron, is_group=0,
 *                    unknown_sender_policy=strict, name="Vault Cron"
 *   - mga wiring     session_mode='per-thread', engage_mode='pattern',
 *                    engage_pattern='.', priority=0
 *
 * WHAT IT DELETES
 *   - agent_groups row `ag-c795846fbaf3` (Vault Assignments) and its child
 *     rows in: messaging_group_agents, user_roles, agent_group_members,
 *     sessions, pending_approvals, agent_destinations,
 *     pending_sender_approvals, pending_channel_approvals.
 *   - agent_groups row `ag-7b1075557b60` (Vault Haiku Extractor) and the
 *     same set of child rows.
 *   - On-disk folders `groups/vault/` and `groups/vault_haiku/` if they
 *     still exist (may contain `logs/` and/or `CLAUDE.local.md`).
 *
 * PRE-FLIGHT EXPECTATIONS
 *   - `data/v2.db` exists and the host has been booted against it at least
 *     once (so the `agent_groups` row ag-dd6c3e869f79 is present).
 *   - No pre-existing (channel_type='cli', platform_id='vault-cron')
 *     messaging_groups row bound to a DIFFERENT agent_group. If there is,
 *     the wiring step is idempotent but the script does NOT rebind it;
 *     inspect manually before proceeding.
 *
 * HOW TO RUN
 *   (from the nanoclaw project root, with the service stopped or running —
 *   WAL mode tolerates concurrent access)
 *
 *     pnpm exec tsx scripts/wire-vault-cron.ts
 *
 * EXIT CODES
 *   0   success (all steps applied or already in desired state)
 *   1   failure (verification failed, DB error, missing agent group, etc.)
 */
import fs from 'fs';
import path from 'path';

import { DATA_DIR, GROUPS_DIR } from '../src/config.js';
import { deleteAgentGroup, getAgentGroup } from '../src/db/agent-groups.js';
import { getDb, initDb } from '../src/db/connection.js';
import {
  createMessagingGroup,
  createMessagingGroupAgent,
  getMessagingGroupAgentByPair,
  getMessagingGroupByPlatform,
} from '../src/db/messaging-groups.js';
import { runMigrations } from '../src/db/migrations/index.js';
import { getUserRoles, grantRole } from '../src/modules/permissions/db/user-roles.js';
import { upsertUser } from '../src/modules/permissions/db/users.js';
import { log } from '../src/log.js';

const VAULT_AGENT_GROUP_ID = 'ag-dd6c3e869f79';
const ORPHAN_AGENT_GROUP_IDS = ['ag-c795846fbaf3', 'ag-7b1075557b60'] as const;
const ORPHAN_FOLDERS = ['vault', 'vault_haiku'] as const;

const CRON_CHANNEL = 'cli';
const CRON_PLATFORM_ID = 'vault-cron';
const CRON_USER_ID = `${CRON_CHANNEL}:${CRON_PLATFORM_ID}`;
const CRON_DISPLAY = 'Vault Cron';

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ensureUser(now: string): void {
  upsertUser({
    id: CRON_USER_ID,
    kind: 'bot',
    display_name: CRON_DISPLAY,
    created_at: now,
  });
  log.info('user upserted', { id: CRON_USER_ID });
}

function ensureOwnerRoleScoped(now: string): void {
  const existing = getUserRoles(CRON_USER_ID);
  // Owner rows are always global in this schema (grantRole enforces
  // agent_group_id === null for owner). The task requests "owner role scoped
  // to ag-dd6c3e869f79" — the closest enforceable equivalent is an `admin`
  // grant scoped to that agent group, which gives full admin privilege over
  // the group (see hasAdminPrivilege). We intentionally use 'admin' here.
  const alreadyAdmin = existing.some(
    (r) => r.role === 'admin' && r.agent_group_id === VAULT_AGENT_GROUP_ID,
  );
  if (alreadyAdmin) {
    log.info('admin role already granted (scoped)', {
      user_id: CRON_USER_ID,
      agent_group_id: VAULT_AGENT_GROUP_ID,
    });
    return;
  }
  grantRole({
    user_id: CRON_USER_ID,
    role: 'admin',
    agent_group_id: VAULT_AGENT_GROUP_ID,
    granted_by: null,
    granted_at: now,
  });
  log.info('granted scoped admin role', {
    user_id: CRON_USER_ID,
    agent_group_id: VAULT_AGENT_GROUP_ID,
  });
}

function ensureMessagingGroup(now: string): string {
  const existing = getMessagingGroupByPlatform(CRON_CHANNEL, CRON_PLATFORM_ID);
  if (existing) {
    log.info('messaging group already exists', {
      id: existing.id,
      channel_type: CRON_CHANNEL,
      platform_id: CRON_PLATFORM_ID,
    });
    return existing.id;
  }
  const mgId = generateId('mg');
  createMessagingGroup({
    id: mgId,
    channel_type: CRON_CHANNEL,
    platform_id: CRON_PLATFORM_ID,
    name: CRON_DISPLAY,
    is_group: 0,
    unknown_sender_policy: 'strict',
    created_at: now,
  });
  log.info('created messaging group', {
    id: mgId,
    channel_type: CRON_CHANNEL,
    platform_id: CRON_PLATFORM_ID,
  });
  return mgId;
}

function ensureWiring(messagingGroupId: string, now: string): void {
  const existing = getMessagingGroupAgentByPair(messagingGroupId, VAULT_AGENT_GROUP_ID);
  if (existing) {
    log.info('wiring already exists', {
      id: existing.id,
      messaging_group_id: messagingGroupId,
      agent_group_id: VAULT_AGENT_GROUP_ID,
    });
    return;
  }
  const mgaId = generateId('mga');
  createMessagingGroupAgent({
    id: mgaId,
    messaging_group_id: messagingGroupId,
    agent_group_id: VAULT_AGENT_GROUP_ID,
    engage_mode: 'pattern',
    engage_pattern: '.',
    sender_scope: 'all',
    ignored_message_policy: 'drop',
    session_mode: 'per-thread',
    priority: 0,
    created_at: now,
  });
  log.info('created wiring', {
    id: mgaId,
    messaging_group_id: messagingGroupId,
    agent_group_id: VAULT_AGENT_GROUP_ID,
    session_mode: 'per-thread',
  });
}

/**
 * Delete an agent group and all of its child rows. Uses raw SQL because the
 * codebase has no high-level "cascade-delete an agent group" helper —
 * `deleteAgentGroup` only drops the row itself and would fail any foreign
 * key check on its children.
 *
 * Child tables (all FK-referencing `agent_groups(id)` either directly or
 * transitively):
 *   - messaging_group_agents.agent_group_id
 *   - user_roles.agent_group_id                 (scoped admin grants)
 *   - agent_group_members.agent_group_id
 *   - sessions.agent_group_id
 *   - pending_approvals.agent_group_id
 *   - agent_destinations.agent_group_id         (module-owned; may not exist)
 *   - pending_sender_approvals.agent_group_id
 *   - pending_channel_approvals.agent_group_id
 *
 * We use `PRAGMA defer_foreign_keys = ON` and wrap everything in a single
 * transaction so the order of DELETEs doesn't matter for FK validity. All
 * tables are checked for existence first (module migrations may not be
 * applied, leaving `agent_destinations` absent on some installs).
 */
function cascadeDeleteAgentGroup(agentGroupId: string): void {
  const db = getDb();
  const ag = getAgentGroup(agentGroupId);
  if (!ag) {
    log.info('orphan agent group already absent', { id: agentGroupId });
    return;
  }

  const tableExists = (name: string): boolean => {
    const row = db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ? LIMIT 1`)
      .get(name);
    return row !== undefined;
  };

  const childTables: { table: string; column: string }[] = [
    { table: 'messaging_group_agents', column: 'agent_group_id' },
    { table: 'user_roles', column: 'agent_group_id' },
    { table: 'agent_group_members', column: 'agent_group_id' },
    { table: 'sessions', column: 'agent_group_id' },
    { table: 'pending_approvals', column: 'agent_group_id' },
    { table: 'agent_destinations', column: 'agent_group_id' },
    { table: 'pending_sender_approvals', column: 'agent_group_id' },
    { table: 'pending_channel_approvals', column: 'agent_group_id' },
  ];

  const tx = db.transaction(() => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const { table, column } of childTables) {
      if (!tableExists(table)) {
        log.debug('skipping absent table during cascade delete', { table });
        continue;
      }
      const res = db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(agentGroupId);
      if (res.changes > 0) {
        log.info('deleted child rows', {
          table,
          agent_group_id: agentGroupId,
          rows: res.changes,
        });
      }
    }
    deleteAgentGroup(agentGroupId);
  });

  tx();
  log.info('deleted agent group', { id: agentGroupId, name: ag.name });
}

function removeOrphanFolder(name: string): void {
  const full = path.join(GROUPS_DIR, name);
  if (!fs.existsSync(full)) {
    log.info('orphan folder already absent', { path: full });
    return;
  }
  fs.rmSync(full, { recursive: true, force: true });
  log.info('removed orphan folder', { path: full });
}

function main(): void {
  const dbPath = path.join(DATA_DIR, 'v2.db');
  const db = initDb(dbPath);
  runMigrations(db);

  // 1. Verify the target agent group exists. Fail loud if missing — there is
  // nothing to wire against, and creating a new agent group here would be
  // wrong (the ID was chosen by whoever first set it up).
  const targetAg = getAgentGroup(VAULT_AGENT_GROUP_ID);
  if (!targetAg) {
    throw new Error(
      `Required agent group ${VAULT_AGENT_GROUP_ID} ("Vault Nightly Processor") not found in ${dbPath}. Aborting.`,
    );
  }
  log.info('verified target agent group', { id: targetAg.id, name: targetAg.name });

  const now = new Date().toISOString();

  // 2. User + scoped admin role (see ensureOwnerRoleScoped for why admin
  //    instead of owner — owner grants must be global per schema).
  ensureUser(now);
  ensureOwnerRoleScoped(now);

  // 3. Messaging group + wiring.
  const mgId = ensureMessagingGroup(now);
  ensureWiring(mgId, now);

  // 4. Cascade-delete the two orphan agent groups and their child rows.
  for (const orphanId of ORPHAN_AGENT_GROUP_IDS) {
    cascadeDeleteAgentGroup(orphanId);
  }

  // 5. Remove orphan folders on disk.
  for (const folder of ORPHAN_FOLDERS) {
    removeOrphanFolder(folder);
  }

  log.info('wire-vault-cron complete', {
    user: CRON_USER_ID,
    messaging_group: mgId,
    agent_group: VAULT_AGENT_GROUP_ID,
  });
}

try {
  main();
  process.exit(0);
} catch (err) {
  log.error('wire-vault-cron failed', { err });
  process.exit(1);
}
