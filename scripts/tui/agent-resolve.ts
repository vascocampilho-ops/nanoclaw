/**
 * Agent resolution for `nclaw <agent>`. Mirrors the fuzzy-match heuristics
 * of the v1 python `claw` CLI: exact name/folder, then partial unique
 * match, else error with candidates.
 *
 * No-arg default: resolve the global owner from `user_roles`, look up the
 * owner's `user_dms` row, find the agent group wired to that messaging
 * group. Falls back to the first alphabetical agent (with WARN) when the
 * owner has no DM-wired agent yet.
 *
 * Does NOT open the DB — caller must `initDb` + `runMigrations` first.
 */
import type { AgentGroup } from '../../src/types.js';
import { getAllAgentGroups, getAgentGroup } from '../../src/db/agent-groups.js';
import { getMessagingGroupAgents } from '../../src/db/messaging-groups.js';
import { getOwners } from '../../src/modules/permissions/db/user-roles.js';
import { getUserDmsForUser } from '../../src/modules/permissions/db/user-dms.js';

export function resolveAgent(query?: string): AgentGroup {
  const agents = getAllAgentGroups();
  if (agents.length === 0) throw new Error('No agent groups found in v2.db');

  if (query) return matchQuery(query, agents);

  // No query — default to the owner's primary DM-wired agent.
  const owners = getOwners();
  if (owners.length === 0) {
    throw new Error('No agent specified and no owner configured — run /init-first-agent or pass an agent name');
  }
  const ownerId = owners[0].user_id;

  const dms = getUserDmsForUser(ownerId);
  for (const dm of dms) {
    const wirings = getMessagingGroupAgents(dm.messaging_group_id);
    const top = wirings[0]; // already sorted by priority DESC
    if (top) {
      const ag = getAgentGroup(top.agent_group_id);
      if (ag) return ag;
    }
  }

  // Owner exists but no DM-wired agent — fall back with a noisy warning so
  // the operator notices and either passes an explicit name or sets up
  // their DM via the normal channel-wiring flow.
  console.warn(
    `[nclaw] owner ${ownerId} has no DM-wired agent — falling back to first agent alphabetically (${agents[0].name})`,
  );
  return agents[0];
}

export function resolveOwnerSenderId(): string {
  const owners = getOwners();
  if (owners.length === 0) throw new Error('No owner configured — run /init-first-agent first');
  return owners[0].user_id;
}

function matchQuery(query: string, agents: AgentGroup[]): AgentGroup {
  const q = query.toLowerCase();

  // Exact name or folder match wins outright.
  const exact = agents.find((a) => a.name.toLowerCase() === q || a.folder.toLowerCase() === q);
  if (exact) return exact;

  // Partial match — substring on either name or folder.
  const partial = agents.filter((a) => a.name.toLowerCase().includes(q) || a.folder.toLowerCase().includes(q));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    const names = partial.map((a) => `"${a.name}"`).join(', ');
    throw new Error(`Ambiguous agent query "${query}". Matches: ${names}`);
  }

  throw new Error(`Agent "${query}" not found. Run \`nclaw --list-agents\` to see options.`);
}
