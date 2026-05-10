// Stub for Phase 1 of the TUI port. The real openclaw GatewayChatClient
// is a WebSocket client to a remote gateway. nanoclaw replaces it with
// CliSocketChatClient (Unix socket to the local host). The class is
// re-exported so `instanceof GatewayChatClient` checks in tui.ts still
// resolve, but no nanoclaw flow actually constructs one.
import type { ChatSendOptions, TuiAgentsList, TuiBackend, TuiEvent, TuiModelChoice, TuiSessionList } from './tui-backend.js';
import type { SessionsPatchParams, SessionsPatchResult } from './gateway/protocol/index.js';

export class GatewayChatClient implements TuiBackend {
  connection: { url: string; token?: string; password?: string };
  onEvent?: (evt: TuiEvent) => void;
  onConnected?: () => void;
  onDisconnected?: (reason: string) => void;
  onGap?: (info: { expected: number; received: number }) => void;

  constructor(opts: { url: string; token?: string; password?: string }) {
    this.connection = opts;
  }

  static async connect(opts: { url?: string; token?: string; password?: string }): Promise<GatewayChatClient> {
    const c = new GatewayChatClient({ url: opts.url ?? '', token: opts.token, password: opts.password });
    c.start();
    return c;
  }

  start(): void {}
  stop(): void {}
  async sendChat(_opts: ChatSendOptions): Promise<{ runId: string }> {
    return { runId: 'gateway-stub' };
  }
  async abortChat(): Promise<{ ok: boolean; aborted: boolean }> {
    return { ok: true, aborted: false };
  }
  async loadHistory(): Promise<unknown> {
    return [];
  }
  async listSessions(): Promise<TuiSessionList> {
    return { ts: Date.now(), path: this.connection.url, count: 0, sessions: [] };
  }
  async listAgents(): Promise<TuiAgentsList> {
    return { defaultId: '', mainKey: '', scope: 'global', agents: [] };
  }
  async patchSession(opts: SessionsPatchParams): Promise<SessionsPatchResult> {
    return { ok: true, sessionId: opts.sessionId ?? '' };
  }
  async resetSession(): Promise<unknown> {
    return { ok: true };
  }
  async getGatewayStatus(): Promise<unknown> {
    return { connected: false };
  }
  async listModels(): Promise<TuiModelChoice[]> {
    return [];
  }
}
