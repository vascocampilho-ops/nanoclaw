# Channel-Approval Multi-Agent Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the MVP first-agent-only Approve/Ignore card with a multi-agent picker (one button per agent group + Ignore), and add an owner-sender auto-wire fast path that skips the card entirely when the sender is an admin AND only one agent group exists. Implements ACTION-ITEMS item 22.

**Architecture:** Two surface-level changes in `src/modules/permissions/`:
1. `channel-approval.ts` — `requestChannelApproval()` queries `getAllAgentGroups()`, decides between auto-wire fast path (admin sender + single group) and a per-group button card. Approver is picked with `pickApprover(null)` instead of being scoped to one group.
2. `index.ts` — `handleChannelApprovalResponse()` parses `value` as either `agent-group-<id>` (use that as the wiring target) or `reject` (deny + denied_at). The wiring/replay logic moves into a shared `wireChannelToAgent()` helper so the auto-wire path can reuse it.

`pending_channel_approvals.agent_group_id` stays NOT NULL — we keep storing the "first" agent group at request time as a placeholder; the click value is the source of truth at decision time. No DB migration needed.

**"Create new" sub-flow is explicitly out of scope** (open spec; defer per ACTION-ITEMS guidance).

**Tech Stack:** TypeScript / Node 22 / vitest 4 / better-sqlite3 / pnpm

---

## File Structure

| File | Action | Responsibility |
|------|--------|----------------|
| `src/modules/permissions/channel-approval.ts` | Modify | Auto-wire fast path; build per-agent buttons; use `pickApprover(null)` |
| `src/modules/permissions/index.ts` | Modify | `handleChannelApprovalResponse` parses `agent-group-<id>` value; extract `wireChannelToAgent` helper |
| `src/modules/permissions/channel-approval.test.ts` | Modify | Update existing tests to new value format; add picker + auto-wire cases |

---

## Task 1: Extract `wireChannelToAgent` helper (pure refactor)

**Files:**
- Modify: `src/modules/permissions/index.ts:283-391` (existing `handleChannelApprovalResponse`)

**Why now:** Both the response handler and the auto-wire fast path need the wiring + replay logic. Extracting first means both paths use the same code with no duplication.

- [ ] **Step 1: Run baseline tests for the file**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts
```
Expected: PASS (8 tests).

- [ ] **Step 2: Add the helper at the bottom of `src/modules/permissions/index.ts` (above `registerResponseHandler(handleChannelApprovalResponse)`)**

```typescript
/**
 * Wire a messaging group to an agent group with channel-kind defaults, admit
 * the triggering sender so sender_scope='known' doesn't bounce them, then
 * replay the original event. Shared between the response handler (admin
 * picked from the card) and the auto-wire fast path (admin sender + single
 * agent group, no card).
 *
 * Returns the new mga id for logging. Throws on DB errors so the caller can
 * decide whether to surface to the user.
 */
async function wireChannelToAgent(opts: {
  messagingGroupId: string;
  agentGroupId: string;
  event: InboundEvent;
  addedBy: string | null;
}): Promise<string> {
  const { messagingGroupId, agentGroupId, event, addedBy } = opts;

  // DM events have threadId === null on adapters that bridge DMs to a chat
  // surface (Telegram, Resend). Group/channel events have a non-null thread
  // id (Slack thread, Discord thread, Telegram supergroup topic). DMs get
  // engage_mode='pattern' + '.', groups get 'mention-sticky'.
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

  // Auto-admit the triggering sender. Without this, the replay would bounce
  // through sender-approval (sender_scope='known' + sender-not-a-member).
  const senderUserId = extractAndUpsertUser(event);
  if (senderUserId) {
    addMember({
      user_id: senderUserId,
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
```

- [ ] **Step 3: Replace the wiring block inside `handleChannelApprovalResponse` (lines 339–390 in current file) with a call to the helper**

```typescript
  // Rehydrate the original event for the helper (which inspects threadId
  // for the DM-vs-group default and re-extracts the sender).
  let event: InboundEvent;
  try {
    event = JSON.parse(row.original_message) as InboundEvent;
  } catch (err) {
    log.error('Channel registration: failed to parse stored event', {
      messagingGroupId: row.messaging_group_id,
      err,
    });
    deletePendingChannelApproval(row.messaging_group_id);
    return true;
  }

  // Clear the pending row BEFORE wiring so the gate check on the replayed
  // event sees a wired channel (agentCount > 0) and takes the fan-out path
  // normally.
  deletePendingChannelApproval(row.messaging_group_id);

  const mgaId = await wireChannelToAgent({
    messagingGroupId: row.messaging_group_id,
    agentGroupId: row.agent_group_id,
    event,
    addedBy: approverId,
  });

  log.info('Channel registration approved — wiring created', {
    messagingGroupId: row.messaging_group_id,
    agentGroupId: row.agent_group_id,
    mgaId,
    approverId,
  });

  return true;
```

- [ ] **Step 4: Confirm imports (no change needed — `addMember`, `createMessagingGroupAgent`, `extractAndUpsertUser`, `routeInbound`, `MessagingGroupAgent`, `InboundEvent` are all already imported in `index.ts`)**

Run: `pnpm exec tsc --noEmit`
Expected: PASS (no type errors).

- [ ] **Step 5: Run the channel-approval test file**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts
```
Expected: PASS (8 tests, identical behavior — pure refactor).

- [ ] **Step 6: Commit**

```
git add src/modules/permissions/index.ts
git commit -m "refactor(channel-approval): extract wireChannelToAgent helper"
```

---

## Task 2: Multi-agent picker — card surface

**Files:**
- Modify: `src/modules/permissions/channel-approval.ts:48-156`
- Modify: `src/modules/permissions/channel-approval.test.ts` (add picker test)

**Behavior change:** Card now shows one button per agent group (label = agent group `name`, value = `agent-group-<id>`) plus a final `Ignore` button (value = `reject`). Title becomes `🔌 New channel — wire it?`. Body asks the approver to pick which agent.

The pending row's `agent_group_id` is still populated — we keep writing the first agent group as a placeholder so the existing schema (`NOT NULL`) and click-auth lookup keep working. The value parsed from the click is what actually wires.

- [ ] **Step 1: Write the failing test for "card carries one button per agent group"**

Append to `src/modules/permissions/channel-approval.test.ts` inside the existing `describe('unknown-channel registration flow', ...)` block:

```typescript
  it('builds one button per agent group plus Ignore', async () => {
    const { getDb } = await import('../../db/connection.js');
    // Seed two extra agent groups (test setup already creates ag-1=Andy).
    const { createAgentGroup } = await import('../../db/agent-groups.js');
    createAgentGroup({ id: 'ag-2', name: 'Bea',  folder: 'bea',  agent_provider: null, created_at: now() });
    createAgentGroup({ id: 'ag-3', name: 'Carl', folder: 'carl', agent_provider: null, created_at: now() });

    const { routeInbound } = await import('../../router.js');
    await routeInbound(groupMention('chat-multi'));
    await new Promise((r) => setTimeout(r, 10));

    expect(deliverMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(deliverMock.mock.calls[0][4] as string);
    expect(payload.title).toBe('🔌 New channel — wire it?');
    // Three agent buttons (sorted by name: Andy, Bea, Carl) plus Ignore.
    const values = (payload.options as Array<{ value: string }>).map((o) => o.value);
    expect(values).toEqual(['agent-group-ag-1', 'agent-group-ag-2', 'agent-group-ag-3', 'reject']);
    const labels = (payload.options as Array<{ label: string }>).map((o) => o.label);
    expect(labels).toEqual(['Andy', 'Bea', 'Carl', 'Ignore']);
  });
```

- [ ] **Step 2: Run the test and confirm it fails**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts -t 'builds one button per agent group'
```
Expected: FAIL — current code emits `[Approve, Ignore]` and titles the card `📣 Bot mentioned in new chat`.

- [ ] **Step 3: Replace the body of `requestChannelApproval` in `src/modules/permissions/channel-approval.ts`**

Full new file contents (replace from import block onward):

```typescript
import { normalizeOptions, type RawOption } from '../../channels/ask-question.js';
import { getAllAgentGroups } from '../../db/agent-groups.js';
import { getMessagingGroup } from '../../db/messaging-groups.js';
import { getDeliveryAdapter } from '../../delivery.js';
import { log } from '../../log.js';
import type { InboundEvent } from '../../channels/adapter.js';
import { pickApprovalDelivery, pickApprover } from '../approvals/primitive.js';
import { createPendingChannelApproval, hasInFlightChannelApproval } from './db/pending-channel-approvals.js';

const REJECT_OPTION: RawOption = { label: 'Ignore', selectedLabel: '🙅 Ignored', value: 'reject' };

export interface RequestChannelApprovalInput {
  messagingGroupId: string;
  event: InboundEvent;
}

export async function requestChannelApproval(input: RequestChannelApprovalInput): Promise<void> {
  const { messagingGroupId, event } = input;

  if (hasInFlightChannelApproval(messagingGroupId)) {
    log.debug('Channel registration already in flight — dropping retry', { messagingGroupId });
    return;
  }

  const agentGroups = getAllAgentGroups();
  if (agentGroups.length === 0) {
    log.warn('Channel registration skipped — no agent groups configured. Run /init-first-agent.', {
      messagingGroupId,
    });
    return;
  }

  // Approver picking is no longer scoped to a single target — the picker
  // surfaces all groups, so we ask for global owners/admins.
  const approvers = pickApprover(null);
  if (approvers.length === 0) {
    log.warn('Channel registration skipped — no owner or admin configured', { messagingGroupId });
    return;
  }

  const originMg = getMessagingGroup(messagingGroupId);
  const originChannelType = originMg?.channel_type ?? '';
  const delivery = await pickApprovalDelivery(approvers, originChannelType);
  if (!delivery) {
    log.warn('Channel registration skipped — no DM channel for any approver', { messagingGroupId });
    return;
  }

  const originName = originMg?.name ?? originMg?.platform_id ?? 'an unfamiliar chat';
  const isGroup = originMg?.is_group === 1;

  const title = '🔌 New channel — wire it?';
  const question = isGroup
    ? `Your agent was mentioned in ${originName} on ${originChannelType}. Wire to which agent?`
    : `Someone DM'd your agent on ${originChannelType} (${originName}). Wire to which agent?`;

  // Per-agent button + Ignore. Agent groups are returned sorted by name
  // (`getAllAgentGroups` ORDER BY name) so button order is deterministic.
  const options: RawOption[] = [
    ...agentGroups.map((g) => ({ label: g.name, value: `agent-group-${g.id}` })),
    REJECT_OPTION,
  ];

  // Keep `agent_group_id` populated with the first group as a placeholder.
  // Schema is NOT NULL; the click value supplies the real target at decision
  // time. Click-auth still uses this column for `hasAdminPrivilege` checks
  // when the clicker isn't the designated approver.
  createPendingChannelApproval({
    messaging_group_id: messagingGroupId,
    agent_group_id: agentGroups[0].id,
    original_message: JSON.stringify(event),
    approver_user_id: delivery.userId,
    created_at: new Date().toISOString(),
  });

  const adapter = getDeliveryAdapter();
  if (!adapter) {
    log.error('Channel registration row created but no delivery adapter is wired', { messagingGroupId });
    return;
  }

  try {
    await adapter.deliver(
      delivery.messagingGroup.channel_type,
      delivery.messagingGroup.platform_id,
      null,
      'chat-sdk',
      JSON.stringify({
        type: 'ask_question',
        questionId: messagingGroupId,
        title,
        question,
        options: normalizeOptions(options),
      }),
    );
    log.info('Channel registration card delivered', {
      messagingGroupId,
      agentCount: agentGroups.length,
      approver: delivery.userId,
    });
  } catch (err) {
    log.error('Channel registration card delivery failed', { messagingGroupId, err });
  }
}

export const REJECT_VALUE = 'reject';
export const AGENT_GROUP_VALUE_PREFIX = 'agent-group-';
```

(Removed `APPROVE_VALUE` — no longer meaningful when value carries the agent id. `REJECT_VALUE` and the new `AGENT_GROUP_VALUE_PREFIX` are kept so the response handler imports symbolic constants instead of magic strings.)

- [ ] **Step 4: Update `handleChannelApprovalResponse` in `src/modules/permissions/index.ts` to parse `agent-group-<id>` values**

Replace the value-parsing + auth section (currently around lines 290–313). The new logic:
1. Parse `value`: either `reject` or `agent-group-<id>`.
2. If neither, return true with a warn (claim but no-op so we don't fall through to other handlers).
3. For agent-group values, resolve the agent group; if it doesn't exist (raced with deletion), warn + claim + delete the pending row.
4. Click-auth uses the *clicked* agent group id for the `hasAdminPrivilege` check (not the placeholder stored in the row).

```typescript
async function handleChannelApprovalResponse(payload: ResponsePayload): Promise<boolean> {
  const row = getPendingChannelApproval(payload.questionId);
  if (!row) return false;

  // Parse the click value into either a reject or a chosen agent-group id.
  let chosenAgentGroupId: string | null = null;
  const isReject = payload.value === REJECT_VALUE;
  if (!isReject) {
    if (!payload.value.startsWith(AGENT_GROUP_VALUE_PREFIX)) {
      log.warn('Channel registration click rejected — unknown value', {
        messagingGroupId: row.messaging_group_id,
        value: payload.value,
      });
      return true;
    }
    chosenAgentGroupId = payload.value.slice(AGENT_GROUP_VALUE_PREFIX.length);
    if (!getAgentGroup(chosenAgentGroupId)) {
      log.warn('Channel registration click rejected — agent group not found', {
        messagingGroupId: row.messaging_group_id,
        chosenAgentGroupId,
      });
      deletePendingChannelApproval(row.messaging_group_id);
      return true;
    }
  }

  // Click-auth: same pattern as sender-approval. For agent-group clicks, the
  // relevant agent for hasAdminPrivilege is the one the user just picked
  // (not the row's placeholder). For rejects, fall back to the placeholder
  // — denying any pending wiring is a low-stakes call that any admin can
  // make.
  const authAgentGroupId = chosenAgentGroupId ?? row.agent_group_id;
  const clickerId = payload.userId ? `${payload.channelType}:${payload.userId}` : null;
  const isAuthorized =
    clickerId !== null && (clickerId === row.approver_user_id || hasAdminPrivilege(clickerId, authAgentGroupId));
  if (!isAuthorized) {
    log.warn('Channel registration click rejected — unauthorized clicker', {
      messagingGroupId: row.messaging_group_id,
      clickerId,
      expectedApprover: row.approver_user_id,
    });
    return true;
  }
  const approverId = clickerId;

  if (isReject) {
    setMessagingGroupDeniedAt(row.messaging_group_id, new Date().toISOString());
    deletePendingChannelApproval(row.messaging_group_id);
    log.info('Channel registration denied', {
      messagingGroupId: row.messaging_group_id,
      approverId,
    });
    return true;
  }

  let event: InboundEvent;
  try {
    event = JSON.parse(row.original_message) as InboundEvent;
  } catch (err) {
    log.error('Channel registration: failed to parse stored event', {
      messagingGroupId: row.messaging_group_id,
      err,
    });
    deletePendingChannelApproval(row.messaging_group_id);
    return true;
  }

  deletePendingChannelApproval(row.messaging_group_id);

  // chosenAgentGroupId is non-null on the non-reject branch (asserted by the
  // value-parsing block above). Use a non-null assertion to satisfy TS.
  const targetAgentGroupId = chosenAgentGroupId!;
  const mgaId = await wireChannelToAgent({
    messagingGroupId: row.messaging_group_id,
    agentGroupId: targetAgentGroupId,
    event,
    addedBy: approverId,
  });

  log.info('Channel registration approved — wiring created', {
    messagingGroupId: row.messaging_group_id,
    agentGroupId: targetAgentGroupId,
    mgaId,
    approverId,
  });

  return true;
}
```

- [ ] **Step 5: Add the imports the new handler needs to `src/modules/permissions/index.ts`**

In the import block at the top of the file, add:

```typescript
import { getAgentGroup } from '../../db/agent-groups.js';
import { AGENT_GROUP_VALUE_PREFIX, REJECT_VALUE, requestChannelApproval } from './channel-approval.js';
```

(Replace the existing `import { requestChannelApproval } from './channel-approval.js';` line — the new line consolidates both.)

- [ ] **Step 6: Update existing tests in `src/modules/permissions/channel-approval.test.ts` that use `value: 'approve'` to use `value: 'agent-group-ag-1'`**

There are three call sites to update — all in the existing `it('approve → ...')`, `it('approve on a DM ...')`, and `it('rejects clicks from an unauthorized user ...')` tests. Search for `value: 'approve'` and replace with `value: 'agent-group-ag-1'`. Leave `value: 'reject'` call sites unchanged.

The test that asserts `payload.question` contains `'Andy'` must also be updated since the new copy says "Wire to which agent?" without naming a single target. Change:
```typescript
expect(payload.question).toContain('Andy');
```
to:
```typescript
expect(payload.question).toContain('Wire to which agent?');
```

- [ ] **Step 7: Run the channel-approval test file**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts
```
Expected: PASS (9 tests — 8 existing + new picker test).

- [ ] **Step 8: Run typecheck**

```
pnpm exec tsc --noEmit
```
Expected: PASS.

- [ ] **Step 9: Commit**

```
git add src/modules/permissions/channel-approval.ts src/modules/permissions/index.ts src/modules/permissions/channel-approval.test.ts
git commit -m "feat(channel-approval): multi-agent picker card

Replaces the MVP first-agent-only Approve/Ignore card with one button
per agent group (label = name, value = agent-group-<id>) + Ignore.
Approver picking switches to pickApprover(null) since the target is
no longer pre-selected. Response handler parses the click value into
the chosen agent group and uses it as the wiring target.

ACTION-ITEMS item 22 (partial — auto-wire fast path follows)."
```

---

## Task 3: Owner-sender auto-wire fast path

**Files:**
- Modify: `src/modules/permissions/channel-approval.ts`
- Modify: `src/modules/permissions/index.ts` (export `wireChannelToAgent` so channel-approval can call it)
- Modify: `src/modules/permissions/channel-approval.test.ts` (auto-wire test)

**Behavior:** Before delivering the card, if the inbound sender is an owner/admin AND exactly one agent group exists, wire the channel to that agent group, replay the event, and skip the card entirely. This is the "I just added the bot myself" common case — silent seamless flow.

For all other cases (stranger sender, or admin sender + multi-agent install), the card flow from Task 2 fires.

- [ ] **Step 1: Move `wireChannelToAgent` from `index.ts` to a new file so `channel-approval.ts` can import it without a circular dep**

`channel-approval.ts` already imports from `../approvals/primitive.js` and several DB modules. `index.ts` imports `requestChannelApproval` from `channel-approval.ts`. Putting `wireChannelToAgent` in `index.ts` and importing it from `channel-approval.ts` would create a cycle.

Create `src/modules/permissions/wire-channel.ts`:

```typescript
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
```

(Sender extraction stays in `index.ts` — that's where `extractAndUpsertUser` lives. The helper takes a pre-extracted user id so `wire-channel.ts` doesn't need to re-import the parser.)

- [ ] **Step 2: Update `index.ts` to delegate to the new helper**

Remove the `wireChannelToAgent` function added in Task 1. In `handleChannelApprovalResponse`, replace the call to local `wireChannelToAgent` with a call to the imported one and pass the extracted sender id explicitly:

Add to imports:
```typescript
import { wireChannelToAgent } from './wire-channel.js';
```

Replace the wire-channel call inside the handler:
```typescript
  const triggeringSenderUserId = extractAndUpsertUser(event);
  const mgaId = await wireChannelToAgent({
    messagingGroupId: row.messaging_group_id,
    agentGroupId: targetAgentGroupId,
    event,
    addedBy: approverId,
    triggeringSenderUserId,
  });
```

- [ ] **Step 3: Run the channel-approval tests to confirm Task 1 + 2 still green after the move**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts
```
Expected: PASS (9 tests).

- [ ] **Step 4: Write the failing auto-wire fast-path test**

Add at the end of the existing `describe('unknown-channel registration flow', ...)` block in `channel-approval.test.ts`:

```typescript
  it('auto-wires when the sender is an admin and exactly one agent group exists', async () => {
    // Make the triggering sender 'caller' an admin so they qualify for the
    // fast path. Test setup creates 'telegram:owner' as global owner and
    // ag-1 as the sole agent group.
    const { upsertUser } = await import('./db/users.js');
    const { grantRole } = await import('./db/user-roles.js');
    upsertUser({ id: 'telegram:caller', kind: 'telegram', display_name: 'Caller', created_at: now() });
    grantRole({
      user_id: 'telegram:caller',
      role: 'admin',
      agent_group_id: null,
      granted_by: null,
      granted_at: now(),
    });

    const { wakeContainer } = await import('../../container-runner.js');
    (wakeContainer as unknown as ReturnType<typeof vi.fn>).mockClear();

    const { routeInbound } = await import('../../router.js');
    await routeInbound(groupMention('chat-fast'));
    await new Promise((r) => setTimeout(r, 10));

    // No card delivered — fast path skipped it.
    expect(deliverMock).not.toHaveBeenCalled();

    const { getDb } = await import('../../db/connection.js');
    // No pending row — wiring went straight in.
    const pendingCount = (
      getDb().prepare('SELECT COUNT(*) AS c FROM pending_channel_approvals').get() as { c: number }
    ).c;
    expect(pendingCount).toBe(0);

    // Wiring exists with mention-sticky defaults (groupMention has threadId).
    const mga = getDb()
      .prepare('SELECT engage_mode, agent_group_id FROM messaging_group_agents WHERE agent_group_id = ?')
      .get('ag-1') as { engage_mode: string; agent_group_id: string };
    expect(mga.engage_mode).toBe('mention-sticky');

    // Replay woke the container.
    expect(wakeContainer).toHaveBeenCalled();
  });

  it('still delivers a card when the admin sender exists but multiple agent groups do', async () => {
    const { createAgentGroup } = await import('../../db/agent-groups.js');
    createAgentGroup({ id: 'ag-2', name: 'Bea', folder: 'bea', agent_provider: null, created_at: now() });

    const { upsertUser } = await import('./db/users.js');
    const { grantRole } = await import('./db/user-roles.js');
    upsertUser({ id: 'telegram:caller', kind: 'telegram', display_name: 'Caller', created_at: now() });
    grantRole({
      user_id: 'telegram:caller',
      role: 'admin',
      agent_group_id: null,
      granted_by: null,
      granted_at: now(),
    });

    const { routeInbound } = await import('../../router.js');
    await routeInbound(groupMention('chat-multi-admin'));
    await new Promise((r) => setTimeout(r, 10));

    // Card delivered — multi-agent install means even an admin sender picks
    // explicitly.
    expect(deliverMock).toHaveBeenCalledTimes(1);
    const { getDb } = await import('../../db/connection.js');
    const pendingCount = (
      getDb().prepare('SELECT COUNT(*) AS c FROM pending_channel_approvals').get() as { c: number }
    ).c;
    expect(pendingCount).toBe(1);
  });
```

- [ ] **Step 5: Run the new tests and confirm they fail**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts -t 'auto-wires|still delivers a card'
```
Expected: FAIL — fast path doesn't exist yet, so the first test sees a card.

- [ ] **Step 6: Implement the fast path in `requestChannelApproval`**

The fast path needs:
- Sender extraction (re-use the resolver pattern)
- Admin check (`hasAdminPrivilege` accepts a userId + agentGroupId — pass the lone agent group)
- Wiring + replay via `wireChannelToAgent`

Add to `channel-approval.ts` imports:
```typescript
import { extractSenderUserId } from './sender-extract.js';
import { hasAdminPrivilege } from './db/user-roles.js';
import { wireChannelToAgent } from './wire-channel.js';
```

Insert the fast-path block in `requestChannelApproval` immediately after the `agentGroups.length === 0` early-return:

```typescript
  // Fast path: admin sender + single agent group → auto-wire silently.
  // This covers "I (the owner) just added the bot to a new chat" — no point
  // making them tap a card to approve their own action when there's only
  // one possible target.
  if (agentGroups.length === 1) {
    const senderUserId = extractSenderUserId(event);
    if (senderUserId && hasAdminPrivilege(senderUserId, agentGroups[0].id)) {
      log.info('Channel registration auto-wired (admin sender + single agent group)', {
        messagingGroupId,
        agentGroupId: agentGroups[0].id,
        senderUserId,
      });
      await wireChannelToAgent({
        messagingGroupId,
        agentGroupId: agentGroups[0].id,
        event,
        addedBy: senderUserId,
        triggeringSenderUserId: senderUserId,
      });
      return;
    }
  }
```

- [ ] **Step 7: Extract `extractSenderUserId` into a shared helper that does NOT upsert**

The existing `extractAndUpsertUser` in `index.ts` upserts the user as a side effect. The fast path needs the userId for an admin lookup *before* deciding whether to wire — upserting at that point is fine, but the function isn't exported and `channel-approval.ts` shouldn't import from `index.ts` (would form a cycle).

Create `src/modules/permissions/sender-extract.ts`:

```typescript
/**
 * Extract the sender's namespaced user id from an InboundEvent payload, and
 * upsert the `users` row on first sight (same behavior the router-side
 * sender resolver uses).
 *
 * Lifted out of permissions/index.ts so it can be imported by sibling
 * helpers (channel-approval auto-wire, future hooks) without going through
 * index.ts and creating a circular dependency.
 */
import type { InboundEvent } from '../../channels/adapter.js';
import { getUser, upsertUser } from './db/users.js';

export function extractSenderUserId(event: InboundEvent): string | null {
  let content: Record<string, unknown>;
  try {
    content = JSON.parse(event.message.content) as Record<string, unknown>;
  } catch {
    return null;
  }

  const senderIdField = typeof content.senderId === 'string' ? content.senderId : undefined;
  const senderField = typeof content.sender === 'string' ? content.sender : undefined;
  const author =
    typeof content.author === 'object' && content.author !== null
      ? (content.author as Record<string, unknown>)
      : undefined;
  const authorUserId = typeof author?.userId === 'string' ? (author.userId as string) : undefined;
  const senderName =
    (typeof content.senderName === 'string' ? content.senderName : undefined) ??
    (typeof author?.fullName === 'string' ? (author.fullName as string) : undefined) ??
    (typeof author?.userName === 'string' ? (author.userName as string) : undefined);

  const rawHandle = senderIdField ?? senderField ?? authorUserId;
  if (!rawHandle) return null;

  const userId = rawHandle.includes(':') ? rawHandle : `${event.channelType}:${rawHandle}`;
  if (!getUser(userId)) {
    upsertUser({
      id: userId,
      kind: event.channelType,
      display_name: senderName ?? null,
      created_at: new Date().toISOString(),
    });
  }
  return userId;
}
```

Then in `src/modules/permissions/index.ts`, replace the local `extractAndUpsertUser` definition (currently lines 41–77) with a re-export:

```typescript
import { extractSenderUserId as extractAndUpsertUser } from './sender-extract.js';
```

(Keep the local name `extractAndUpsertUser` everywhere it's referenced inside `index.ts` so existing call sites keep working.)

- [ ] **Step 8: Run the channel-approval test file**

```
pnpm exec vitest run src/modules/permissions/channel-approval.test.ts
```
Expected: PASS (11 tests — 9 from Task 2 + 2 new).

- [ ] **Step 9: Run the full suite**

```
pnpm test
```
Expected: PASS (282 tests = 280 baseline + 2 new).

- [ ] **Step 10: Run typecheck and lint**

```
pnpm exec tsc --noEmit
pnpm run lint
```
Expected: PASS.

- [ ] **Step 11: Commit**

```
git add src/modules/permissions/channel-approval.ts src/modules/permissions/wire-channel.ts src/modules/permissions/sender-extract.ts src/modules/permissions/index.ts src/modules/permissions/channel-approval.test.ts
git commit -m "feat(channel-approval): owner-sender auto-wire fast path

When the triggering sender is an owner/admin AND exactly one agent
group exists, skip the approval card and wire the channel directly.
Common case: 'I (the owner) just added the bot to a new chat' —
silent seamless flow. Multi-agent installs still go through the
picker card so the admin chooses.

Wiring + replay logic moved to wire-channel.ts, sender extraction
moved to sender-extract.ts, both shared between the response handler
and the fast path.

Closes ACTION-ITEMS item 22 (modulo deferred 'Create new' sub-flow)."
```

---

## Self-Review

**Spec coverage** — checked against ACTION-ITEMS.md item 22:
- ✓ Owner-sender auto-wire fast path with single-agent-group condition (Task 3)
- ✓ Per-agent button card for stranger / multi-agent case (Task 2)
- ✓ Title `🔌 New channel — wire it?` (Task 2)
- ✓ Body asking which agent (Task 2)
- ✓ `pickApprover(null)` for global approver picking (Task 2)
- ✓ Wiring with channel-kind defaults (preserved from existing handler, factored into shared helper in Task 1+3)
- ✓ Replay via `routeInbound` (preserved)
- ✓ Failure modes (no agent groups / no approver / no DM) — all preserved from existing code
- ✗ "Create new" sub-flow — **explicitly deferred per ACTION-ITEMS open scope**
- ✗ Reactive bot-added-to-group platform events — **explicitly deferred per ACTION-ITEMS** ("simpler to stay lazy")

**Placeholder scan:** none. Every step contains the actual code or command.

**Type consistency:**
- `wireChannelToAgent` signature in `wire-channel.ts` matches the call sites in `index.ts` (Task 3 step 2) and `channel-approval.ts` (Task 3 step 6).
- `extractSenderUserId` returns `string | null`, consumed correctly in both the fast-path block and the response handler's auto-admit block.
- `AGENT_GROUP_VALUE_PREFIX` exported from `channel-approval.ts`, imported in `index.ts`.
- `getAllAgentGroups()` returns `AgentGroup[]` ordered by name — matches the expected button order in the picker test.

**Branch state at the end:** three commits on `feat/channel-multi-agent-picker`, each independently buildable and tested.
