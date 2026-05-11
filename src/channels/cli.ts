/**
 * CLI channel — talk to your agent from a local terminal via Unix socket.
 *
 * Always-on, zero-credentials channel that ships with main. The daemon
 * listens on `data/cli.sock`; the `scripts/chat.ts` client connects, writes
 * a JSON line per message, reads JSON lines back. The channel plumbs into
 * the normal router/delivery path like any other adapter — `/clear` and
 * other session-level commands work identically.
 *
 * Wire format: one JSON object per line.
 *
 *   Client → server:
 *     { "text": "user message" }                          # default — talk to cli/local
 *     { "text": "...", "to": {"channelType": "discord",
 *                             "platformId": "discord:@me:149...",
 *                             "threadId": null} }         # route to a specific mg
 *     { "text": "...", "to": {...}, "reply_to": {...} }   # + redirect replies
 *   Server → client:
 *     { "text": "agent reply" }
 *
 * The `to` and `reply_to` addressing is how admin transports (the bootstrap
 * script) inject messages targeting any wired channel. `reply_to` is a
 * router-layer concept — agents cannot set it; it is carried only on
 * inbound events from CLI clients that hold operator privilege (the socket
 * is chmod 0600, so "connected to this socket" ≈ "is the owner").
 *
 * Single-client chat semantics: one connected terminal at a time. A second
 * "chat" connection closes the first with a "superseded" notice. Admin
 * route-opcode connections (`to` set) are one-shot and do NOT evict an
 * active chat client.
 *
 * deliver() silently no-ops when no client is connected. The outbound row
 * is already in outbound.db, so the message isn't lost — it just doesn't
 * reach this run's terminal. Reconnect to see subsequent replies.
 */
import fs from 'fs';
import net from 'net';
import path from 'path';

import { DATA_DIR } from '../config.js';
import { getAllAgentGroups } from '../db/agent-groups.js';
import { getContainerConfig } from '../db/container-configs.js';
import { getSession, getSessionsByAgentGroup } from '../db/sessions.js';
import { log } from '../log.js';
import type { ChannelAdapter, ChannelSetup, DeliveryAddress, InboundEvent, OutboundMessage } from './adapter.js';
import { registerChannelAdapter } from './channel-registry.js';

const PLATFORM_ID = 'local';

function socketPath(): string {
  return path.join(DATA_DIR, 'cli.sock');
}

function createAdapter(): ChannelAdapter {
  let server: net.Server | null = null;
  let client: net.Socket | null = null;

  const adapter: ChannelAdapter = {
    name: 'cli',
    channelType: 'cli',
    supportsThreads: false,

    async setup(config: ChannelSetup): Promise<void> {
      const sock = socketPath();

      // Stale socket cleanup: a previous run that crashed may have left the
      // file behind, and net.createServer refuses to bind to an existing path.
      try {
        fs.unlinkSync(sock);
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e.code !== 'ENOENT') {
          log.warn('Failed to unlink stale CLI socket (will try to bind anyway)', { sock, err });
        }
      }

      server = net.createServer((socket) => handleConnection(socket, config));
      await new Promise<void>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(sock, () => {
          // Tighten perms so only the owner can connect. Unix socket files
          // obey filesystem perms — 0700 on the socket means other local
          // users can't send into this agent.
          try {
            fs.chmodSync(sock, 0o600);
          } catch (err) {
            log.warn('Failed to chmod CLI socket (continuing)', { sock, err });
          }
          log.info('CLI channel listening', { sock });
          resolve();
        });
      });
    },

    async teardown(): Promise<void> {
      if (client) {
        try {
          client.end();
        } catch {
          // swallow — teardown is best-effort
        }
        client = null;
      }
      if (server) {
        await new Promise<void>((resolve) => {
          server!.close(() => resolve());
        });
        server = null;
      }
      // Remove the socket file so a relaunch doesn't trip over it.
      try {
        fs.unlinkSync(socketPath());
      } catch {
        // swallow
      }
    },

    isConnected(): boolean {
      return server !== null;
    },

    async deliver(platformId, _threadId, message: OutboundMessage): Promise<string | undefined> {
      // The cli adapter is single-client by design — any cli/local* delivery
      // goes to the connected chat client. Per-agent platform IDs like
      // `local-<folder>` are routing aliases the host stamps on outbound
      // rows when the inbound flowed through `cli/local-<folder>` (the
      // per-agent mg auto-created by the TUI launcher); at the socket they
      // all map to the same connected terminal. Other platform IDs (e.g.
      // `vault-cron`, used by transient cron clients that disconnect after
      // sending) are dropped silently — no live socket to write to.
      if (platformId !== PLATFORM_ID && !platformId.startsWith('local-')) return undefined;
      if (!client) {
        // No live terminal — outbound row is already persisted, so this
        // isn't a data loss. User will see it on the next connect cycle
        // (or never, if we don't add scroll-back). Not worth throwing.
        return undefined;
      }
      const text = extractText(message);
      if (text === null) return undefined;
      try {
        // Envelope: {event, payload}. The TUI client distinguishes chat frames
        // from RPC responses; legacy clients reading `msg.text` were updated in
        // the same change (scripts/chat.ts).
        client.write(JSON.stringify({ event: 'chat', payload: { text } }) + '\n');
      } catch (err) {
        log.warn('Failed to write to CLI client', { err });
      }
      return undefined;
    },
  };

  function handleConnection(socket: net.Socket, config: ChannelSetup): void {
    // Defer the chat-slot swap until we see the first line — if it turns out
    // to be a routed (`to`-bearing) one-shot, we leave the existing chat
    // client in place. Only plain chat connections participate in supersede.
    let claimedChatSlot = false;

    const claimChatSlot = () => {
      if (claimedChatSlot) return;
      claimedChatSlot = true;
      if (client && client !== socket) {
        try {
          client.write(JSON.stringify({ text: '[superseded by a newer client]' }) + '\n');
          client.end();
        } catch {
          // swallow
        }
      }
      client = socket;
      log.info('CLI client connected');
    };

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        void handleLine(line, config, claimChatSlot, socket);
      }
    });

    // TUI clients (`scripts/tui/`) call `claim_chat` after connect so they
    // can hold the chat slot while sending routed frames. Without this
    // primitive, the only way to claim the slot is to send a plain chat
    // frame, which is a real user message — fine for `scripts/chat.ts`,
    // wrong for a TUI that needs the slot held silently. The closure
    // captures `claimChatSlot`; `handleLine` threads it into `handleRpc`.
    // See PROTOCOL.md and src/channels/cli.test.ts for the contract.

    socket.on('close', () => {
      if (client === socket) client = null;
      if (claimedChatSlot) log.info('CLI client disconnected');
    });

    socket.on('error', (err) => {
      log.warn('CLI client socket error', { err });
    });
  }

  async function handleLine(
    line: string,
    config: ChannelSetup,
    claimChatSlot: () => void,
    socket: net.Socket,
  ): Promise<void> {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(line);
    } catch (err) {
      log.warn('CLI: ignoring non-JSON line from client', { line });
      return;
    }

    // RPC branch — replies on this connection without claiming the chat slot
    // (so a TUI client can interleave chat-slot-affecting writes and idle
    // RPC). The one exception is `claim_chat`, which is the explicit slot
    // primitive used by TUI clients before sending routed frames.
    if (typeof payload.rpc === 'string') {
      const id = typeof payload.id === 'string' ? payload.id : null;
      try {
        const result = await handleRpc(payload.rpc, payload, claimChatSlot);
        socket.write(JSON.stringify({ event: 'rpc.result', id, payload: result }) + '\n');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        socket.write(JSON.stringify({ event: 'rpc.error', id, payload: { message } }) + '\n');
      }
      return;
    }

    if (typeof payload.text !== 'string' || payload.text.length === 0) return;

    const to = parseAddress(payload.to);
    const replyTo = parseAddress(payload.reply_to);

    if (to) {
      // Routed message — admin transport. Build a full InboundEvent targeting
      // `to`'s channel/platform, and let `reply_to` (if any) redirect replies.
      // Does NOT claim the chat slot, so an active terminal chat isn't evicted.
      const event: InboundEvent = {
        channelType: to.channelType,
        platformId: to.platformId,
        threadId: to.threadId,
        message: {
          id: `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          kind: 'chat',
          timestamp: new Date().toISOString(),
          content: JSON.stringify({
            text: payload.text,
            sender: typeof payload.sender === 'string' ? payload.sender : 'cli',
            senderId: typeof payload.senderId === 'string' ? payload.senderId : `cli:${PLATFORM_ID}`,
          }),
        },
        replyTo: replyTo ?? undefined,
      };
      try {
        await config.onInboundEvent(event);
      } catch (err) {
        log.error('CLI: onInboundEvent threw', { err });
      }
      return;
    }

    // Plain chat — claim the slot (evicting any prior client) and route via
    // the standard onInbound path (adapter injects its own channelType).
    claimChatSlot();
    try {
      await config.onInbound(PLATFORM_ID, null, {
        id: `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: 'chat',
        timestamp: new Date().toISOString(),
        content: {
          text: payload.text,
          sender: 'cli',
          senderId: `cli:${PLATFORM_ID}`,
        },
      });
    } catch (err) {
      log.error('CLI: onInbound threw', { err });
    }
  }

  async function handleRpc(
    name: string,
    payload: Record<string, unknown>,
    claimChatSlot: () => void,
  ): Promise<unknown> {
    switch (name) {
      case 'claim_chat':
        // Idempotent slot claim. Evicts any other chat client via the existing
        // supersede dance. TUI clients call this on connect so they can hold
        // the slot while sending routed frames (which do NOT auto-claim).
        claimChatSlot();
        return { ok: true };
      case 'listAgents':
        return getAllAgentGroups().map((g) => ({ id: g.id, name: g.name, folder: g.folder }));
      case 'listSessions': {
        const agentGroupId = payload.agentGroupId;
        if (typeof agentGroupId !== 'string' || agentGroupId.length === 0) {
          throw new Error('listSessions requires agentGroupId (string)');
        }
        return getSessionsByAgentGroup(agentGroupId).sort((a, b) => {
          const aKey = a.last_active ?? a.created_at;
          const bKey = b.last_active ?? b.created_at;
          return bKey.localeCompare(aKey);
        });
      }
      case 'sessionInfo': {
        // Surfaces metadata the TUI footer wants to render. The host does not
        // track per-session token usage anywhere today (session_state in
        // outbound.db only carries provider continuations; messages_out has
        // no token columns), so contextTokens / inputTokens / outputTokens /
        // totalTokens are documented as future fields in PROTOCOL.md and not
        // returned here. Better to render a blank tokens field than to fake
        // one.
        const agentGroupId = payload.agentGroupId;
        if (typeof agentGroupId !== 'string' || agentGroupId.length === 0) {
          throw new Error('sessionInfo requires agentGroupId (string)');
        }
        const sessionIdHint = typeof payload.sessionId === 'string' ? payload.sessionId : null;
        let session = sessionIdHint ? getSession(sessionIdHint) : undefined;
        if (!session || session.agent_group_id !== agentGroupId) {
          // Fall back to the most recent session for this agent group.
          const sessions = getSessionsByAgentGroup(agentGroupId).sort((a, b) => {
            const aKey = a.last_active ?? a.created_at;
            const bKey = b.last_active ?? b.created_at;
            return bKey.localeCompare(aKey);
          });
          session = sessions[0];
        }
        const cfg = getContainerConfig(agentGroupId);
        return {
          sessionId: session?.id ?? null,
          model: cfg?.model ?? null,
          agentProvider: session?.agent_provider ?? cfg?.provider ?? null,
          lastActive: session?.last_active ?? null,
        };
      }
      default:
        throw new Error(`unknown rpc: ${name}`);
    }
  }

  function parseAddress(raw: unknown): DeliveryAddress | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.channelType !== 'string' || typeof obj.platformId !== 'string') return null;
    const threadId =
      obj.threadId === null || obj.threadId === undefined
        ? null
        : typeof obj.threadId === 'string'
          ? obj.threadId
          : null;
    return {
      channelType: obj.channelType,
      platformId: obj.platformId,
      threadId,
    };
  }

  return adapter;
}

function extractText(message: OutboundMessage): string | null {
  const content = message.content as Record<string, unknown> | string | undefined;
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object' && typeof content.text === 'string') {
    return content.text;
  }
  return null;
}

registerChannelAdapter('cli', { factory: createAdapter });
