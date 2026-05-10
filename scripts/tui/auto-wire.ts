/**
 * Auto-wire helper for the TUI: ensures a per-agent CLI messaging group
 * exists and is wired 1:1 to the requested agent group. Idempotent — safe
 * to call on every `nclaw <agent>` launch.
 *
 * The mg uses `channel_type='cli'`, `platform_id='local-<folder>'`. Each
 * agent group gets its own platform id so routed frames target a single
 * agent rather than fan out. `sender_scope='all'` because the cli.sock
 * filesystem perms (chmod 0600) are the trust boundary, not the sender
 * field.
 *
 * Does NOT open the DB — caller must `initDb` + `runMigrations` first.
 * See `scripts/tui/index.ts` for the launch-time orchestration.
 */
import type { AgentGroup, MessagingGroup } from '../../src/types.js';
import {
  createMessagingGroup,
  createMessagingGroupAgent,
  getMessagingGroupAgentByPair,
  getMessagingGroupByPlatform,
} from '../../src/db/messaging-groups.js';

const CHANNEL_TYPE = 'cli';

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ensureCliWiringForAgent(ag: AgentGroup): MessagingGroup {
  const platformId = `local-${ag.folder}`;
  const now = new Date().toISOString();

  let mg = getMessagingGroupByPlatform(CHANNEL_TYPE, platformId);
  if (!mg) {
    mg = {
      id: generateId('mg'),
      channel_type: CHANNEL_TYPE,
      platform_id: platformId,
      name: `CLI → ${ag.name}`,
      is_group: 0,
      unknown_sender_policy: 'public',
      created_at: now,
    };
    createMessagingGroup(mg);
  }

  if (!getMessagingGroupAgentByPair(mg.id, ag.id)) {
    createMessagingGroupAgent({
      id: generateId('mga'),
      messaging_group_id: mg.id,
      agent_group_id: ag.id,
      engage_mode: 'pattern',
      engage_pattern: '.',
      sender_scope: 'all',
      ignored_message_policy: 'drop',
      session_mode: 'shared',
      priority: 0,
      created_at: now,
    });
  }

  return mg;
}
