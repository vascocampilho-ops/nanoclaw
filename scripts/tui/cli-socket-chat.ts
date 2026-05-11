// nanoclaw transport for the TUI — opens a Unix socket connection to the
// host's `data/cli.sock`, wraps the wire protocol in the openclaw TuiBackend
// interface. Phase 2 added plain-chat send/receive + listAgents/listSessions
// RPCs. Phase 3 adds per-agent routed sends + the claim_chat handshake:
// on connect, the client issues `claim_chat` so it holds the chat slot
// while sending routed frames (which do NOT auto-claim).
import { randomUUID } from 'node:crypto';
import net from 'node:net';

import type { SessionsListParams, SessionsPatchParams, SessionsPatchResult } from './gateway/protocol/index.js';
import type {
  ChatSendOptions,
  TuiAgentsList,
  TuiBackend,
  TuiEvent,
  TuiModelChoice,
  TuiSessionList,
} from './tui-backend.js';

type PendingRpc = { resolve: (v: unknown) => void; reject: (e: Error) => void };

type RawAgent = { id: string; name: string; folder: string };
type RawSession = {
  id: string;
  agent_group_id: string;
  thread_id: string | null;
  status: string;
  last_active?: string | null;
  created_at?: string;
};

export type CliSessionInfo = {
  sessionId: string | null;
  model: string | null;
  agentProvider: string | null;
  lastActive: string | null;
};

export interface RouteTarget {
  channelType: string;
  platformId: string;
  threadId: string | null;
}

export interface CliSocketChatOptions {
  /** When set, sendChat() writes a routed frame targeting this address. */
  target?: RouteTarget;
  /** Stamped on routed frames so the host attributes the message to the operator. */
  senderId?: string;
  /** Returned as `defaultId` from listAgents() when set — drives the TUI header. */
  defaultAgentId?: string;
}

export class CliSocketChatClient implements TuiBackend {
  connection: { url: string };
  onEvent?: (evt: TuiEvent) => void;
  onConnected?: () => void;
  onDisconnected?: (reason: string) => void;
  onGap?: (info: { expected: number; received: number }) => void;

  private socketPath: string;
  private socket: net.Socket | null = null;
  private buffer = '';
  private pendingRpcs = new Map<string, PendingRpc>();
  // The cli.sock wire format has no per-message correlation token. We track
  // the most recent sendChat() and stamp incoming chat envelopes with that
  // (sessionKey, runId). The TUI prevents concurrent sendChats (it sets
  // pendingChatRunId after a send and queues subsequent input), so a single
  // slot is sufficient for Phase 2.
  private lastSendChat: { sessionKey: string; runId: string } | null = null;
  private nextEventSeq = 1;
  private opts: CliSocketChatOptions;

  constructor(socketPath: string, opts: CliSocketChatOptions = {}) {
    this.socketPath = socketPath;
    this.opts = { ...opts };
    this.connection = { url: `unix://${socketPath}` };
  }

  /**
   * Swap the routed-frame destination mid-session. Used by the TUI's
   * `/agent <name>` slash command to re-aim the open connection at a
   * different agent without restarting the process. Clears `lastSendChat`
   * because any in-flight chat reply belongs to the previous target.
   *
   * The `claim_chat` slot doesn't need to be re-claimed — we still own
   * it on the same socket. Subsequent `sendChat` calls will write
   * routed frames pointing at the new `target`.
   */
  setTarget(opts: { target?: RouteTarget; senderId?: string; defaultAgentId?: string }): void {
    if (opts.target !== undefined) this.opts.target = opts.target;
    if (opts.senderId !== undefined) this.opts.senderId = opts.senderId;
    if (opts.defaultAgentId !== undefined) this.opts.defaultAgentId = opts.defaultAgentId;
    this.lastSendChat = null;
  }

  start(): void {
    if (this.socket) return;
    this.buffer = '';
    const sock = net.connect(this.socketPath);
    this.socket = sock;
    sock.on('connect', () => {
      // Hold the chat slot before announcing connectedness. Routed frames
      // (the per-agent flow) don't auto-claim; without claim_chat, replies
      // from the agent never reach this socket. Failure here means routed
      // sends would be silently dropped, so we surface it as a disconnect.
      void this.rpc('claim_chat', {})
        .then(() => this.onConnected?.())
        .catch((err: unknown) => {
          const reason = err instanceof Error ? err.message : String(err);
          this.onDisconnected?.(`claim_chat failed: ${reason}`);
        });
    });
    sock.on('data', (chunk: Buffer) => this.handleChunk(chunk));
    sock.on('close', () => {
      const wasOpen = this.socket === sock;
      if (wasOpen) this.socket = null;
      this.failPendingRpcs(new Error('socket closed'));
      this.onDisconnected?.('socket closed');
    });
    sock.on('error', (err: NodeJS.ErrnoException) => {
      // 'close' fires after 'error', so leave the cleanup to the close handler;
      // here we just surface the reason for onDisconnected.
      this.onDisconnected?.(err.message ?? err.code ?? 'socket error');
    });
  }

  stop(): void {
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        sock.end();
      } catch {
        // teardown best-effort
      }
    }
    this.failPendingRpcs(new Error('client stopped'));
  }

  async sendChat(opts: ChatSendOptions): Promise<{ runId: string }> {
    const runId = opts.runId ?? randomUUID();
    this.lastSendChat = { sessionKey: opts.sessionKey, runId };
    if (this.opts.target && this.opts.senderId) {
      // Routed frame: target a specific messaging group, ask cli.sock to
      // route replies back to us via `reply_to`. The chat slot is already
      // ours from the start() claim_chat handshake, so the host's
      // deliver() to cli/local lands here.
      this.write({
        text: opts.message,
        to: this.opts.target,
        reply_to: { channelType: 'cli', platformId: 'local', threadId: null },
        sender: 'cli',
        senderId: this.opts.senderId,
      });
    } else {
      this.write({ text: opts.message });
    }
    return { runId };
  }

  async abortChat(_opts: { sessionKey: string; runId: string }): Promise<{ ok: boolean; aborted: boolean }> {
    // No abort over cli.sock today — would require a host-side primitive.
    return { ok: true, aborted: false };
  }

  async loadHistory(_opts: { sessionKey: string; limit?: number }): Promise<unknown> {
    // cli.sock has no scrollback persistence. Phase 4 may surface
    // outbound.db history via a new RPC.
    return [];
  }

  async listSessions(opts?: SessionsListParams): Promise<TuiSessionList> {
    const agentGroupId = typeof opts?.agentGroupId === 'string' ? opts.agentGroupId : '';
    if (!agentGroupId) {
      return { ts: Date.now(), path: this.connection.url, count: 0, sessions: [] };
    }
    const raw = (await this.rpc('listSessions', { agentGroupId })) as RawSession[];
    return {
      ts: Date.now(),
      path: this.connection.url,
      count: raw.length,
      sessions: raw.map((s) => ({
        key: s.id,
        sessionId: s.id,
        updatedAt: s.last_active ? Date.parse(s.last_active) : null,
      })),
    };
  }

  async listAgents(): Promise<TuiAgentsList> {
    const raw = (await this.rpc('listAgents', {})) as RawAgent[];
    const first = raw[0];
    return {
      defaultId: this.opts.defaultAgentId ?? first?.id ?? '',
      mainKey: '_main',
      scope: 'global',
      agents: raw.map((g) => ({ id: g.id, name: g.name })),
    };
  }

  /**
   * Read sessionInfo for an agent group (and optionally a specific session)
   * over the cli.sock RPC. Token-count fields are deliberately absent — see
   * scripts/tui/PROTOCOL.md for the rationale (host does not track them
   * today). Returns null fields when the agent group has no sessions yet.
   */
  async sessionInfo(opts: {
    agentGroupId: string;
    sessionId?: string | null;
  }): Promise<CliSessionInfo> {
    const args: Record<string, unknown> = { agentGroupId: opts.agentGroupId };
    if (opts.sessionId) {
      args.sessionId = opts.sessionId;
    }
    const raw = (await this.rpc('sessionInfo', args)) as Partial<CliSessionInfo> | null;
    return {
      sessionId: raw?.sessionId ?? null,
      model: raw?.model ?? null,
      agentProvider: raw?.agentProvider ?? null,
      lastActive: raw?.lastActive ?? null,
    };
  }

  async patchSession(opts: SessionsPatchParams): Promise<SessionsPatchResult> {
    return { ok: true, sessionId: typeof opts.sessionId === 'string' ? opts.sessionId : '' };
  }

  async resetSession(_key: string, _reason?: 'new' | 'reset'): Promise<unknown> {
    return { ok: true };
  }

  async getGatewayStatus(): Promise<unknown> {
    return { connected: this.socket !== null };
  }

  async listModels(): Promise<TuiModelChoice[]> {
    return [];
  }

  // --- internals ---

  private async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.socket) {
      throw new Error('CliSocketChatClient: not connected');
    }
    const id = randomUUID();
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pendingRpcs.set(id, { resolve, reject });
    });
    this.write({ rpc: name, id, ...args });
    return promise;
  }

  private write(obj: unknown): void {
    const sock = this.socket;
    if (!sock || sock.destroyed) return;
    sock.write(`${JSON.stringify(obj)}\n`);
  }

  private handleChunk(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const event = typeof parsed.event === 'string' ? parsed.event : null;

    if (event === 'rpc.result' || event === 'rpc.error') {
      const id = typeof parsed.id === 'string' ? parsed.id : null;
      if (!id) return;
      const pending = this.pendingRpcs.get(id);
      if (!pending) return;
      this.pendingRpcs.delete(id);
      if (event === 'rpc.result') {
        pending.resolve(parsed.payload);
      } else {
        const message = (parsed.payload as Record<string, unknown> | undefined)?.message;
        pending.reject(new Error(typeof message === 'string' ? message : 'rpc error'));
      }
      return;
    }

    if (event === 'chat') {
      const payload = parsed.payload as Record<string, unknown> | undefined;
      const text = typeof payload?.text === 'string' ? payload.text : null;
      if (text === null) return;
      const ctx = this.lastSendChat;
      if (!ctx) {
        // Unsolicited chat (no recent sendChat to attribute it to). The TUI's
        // handleChatEvent gates on sessionKey match, so we'd need to invent a
        // synthetic context — better to drop and surface via a system message
        // in a later phase.
        return;
      }
      this.lastSendChat = null;
      this.onEvent?.({
        event: 'chat',
        seq: this.nextEventSeq++,
        payload: {
          sessionKey: ctx.sessionKey,
          runId: ctx.runId,
          state: 'final',
          message: { content: text },
        },
      });
      return;
    }
  }

  private failPendingRpcs(err: Error): void {
    for (const pending of this.pendingRpcs.values()) {
      pending.reject(err);
    }
    this.pendingRpcs.clear();
  }
}
