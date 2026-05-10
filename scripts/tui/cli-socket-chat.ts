// Replaces openclaw's gateway-chat.ts as the nanoclaw transport. The real
// implementation lands in Phase 2; this stub satisfies the TuiBackend
// contract so the TUI can be wired and rendered against an empty world.
import type { ChatSendOptions, TuiAgentsList, TuiBackend, TuiEvent, TuiModelChoice, TuiSessionList } from './tui-backend.js';
import type { SessionsPatchParams, SessionsPatchResult } from './gateway/protocol/index.js';

export class CliSocketChatClient implements TuiBackend {
  connection: { url: string };
  onEvent?: (evt: TuiEvent) => void;
  onConnected?: () => void;
  onDisconnected?: (reason: string) => void;
  onGap?: (info: { expected: number; received: number }) => void;

  constructor(socketPath: string) {
    this.connection = { url: `unix://${socketPath}` };
  }

  start(): void {
    // Phase 2 will open the Unix socket here.
    queueMicrotask(() => this.onConnected?.());
  }

  stop(): void {
    queueMicrotask(() => this.onDisconnected?.('stopped'));
  }

  async sendChat(_opts: ChatSendOptions): Promise<{ runId: string }> {
    return { runId: 'stub' };
  }

  async abortChat(_opts: { sessionKey: string; runId: string }): Promise<{ ok: boolean; aborted: boolean }> {
    return { ok: true, aborted: false };
  }

  async loadHistory(_opts: { sessionKey: string; limit?: number }): Promise<unknown> {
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

  async resetSession(_key: string, _reason?: 'new' | 'reset'): Promise<unknown> {
    return { ok: true };
  }

  async getGatewayStatus(): Promise<unknown> {
    return { connected: false };
  }

  async listModels(): Promise<TuiModelChoice[]> {
    return [];
  }
}
