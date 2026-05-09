/**
 * Shared "wire a messaging group to an agent group + replay the triggering
 * event" helper. Used by:
 *   - the channel-approval response handler (admin picked from the card)
 *   - the auto-wire fast path in `requestChannelApproval` (admin sender + 1
 *     agent group, no card)
 *
 * Defaults: groups → mention-sticky / no pattern; DMs → pattern + '.'.
 * sender_scope='known' + auto-add the triggering sender as a member so the
 * replay isn't bounced into sender-approval.
 */
import { createMessagingGroupAgent } from '../../db/messaging-groups.js';
import { routeInbound } from '../../router.js';
import { log } from '../../log.js';
import type { InboundEvent } from '../../channels/adapter.js';
import type { MessagingGroupAgent } from '../../types.js';
import { addMember } from './db/agent-group-members.js';

export interface WireChannelOpts {
  messagingGroupId: string;
  agentGroupId: string;
  event: InboundEvent;
  /** User id of the admin authorizing the wiring (approver, or auto-wire sender). Used as `added_by` on the membership row. */
  addedBy: string | null;
  /** The triggering sender's user id (already extracted by caller). When non-null, added as an agent_group_members row so sender_scope='known' doesn't bounce the replay. */
  triggeringSenderUserId: string | null;
}

export async function wireChannelToAgent(opts: WireChannelOpts): Promise<string> {
  const { messagingGroupId, agentGroupId, event, addedBy, triggeringSenderUserId } = opts;

  const isGroup = event.threadId !== null;
  const engageMode: MessagingGroupAgent['engage_mode'] = isGroup ? 'mention-sticky' : 'pattern';
  const engagePattern = isGroup ? null : '.';

  const mgaId = `mga-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  createMessagingGroupAgent({
    id: mgaId,
    messaging_group_id: messagingGroupId,
    agent_group_id: agentGroupId,
    engage_mode: engageMode,
    engage_pattern: engagePattern,
    sender_scope: 'known',
    ignored_message_policy: 'accumulate',
    session_mode: 'shared',
    priority: 0,
    created_at: new Date().toISOString(),
  });

  if (triggeringSenderUserId) {
    addMember({
      user_id: triggeringSenderUserId,
      agent_group_id: agentGroupId,
      added_by: addedBy,
      added_at: new Date().toISOString(),
    });
  }

  try {
    await routeInbound(event);
  } catch (err) {
    log.error('Failed to replay message after channel wiring', {
      messagingGroupId,
      agentGroupId,
      err,
    });
  }

  return mgaId;
}
