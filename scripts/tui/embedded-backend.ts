// Stub for Phase 1 of the TUI port. The real openclaw EmbeddedTuiBackend
// runs the agent in-process; nanoclaw always talks to a separate host
// over cli.sock, so this class never instantiates. It exists only to
// satisfy `import { EmbeddedTuiBackend }` in tui.ts and
// `instanceof EmbeddedTuiBackend` discriminators.
import type { ChatSendOptions, TuiAgentsList, TuiBackend, TuiEvent, TuiModelChoice, TuiSessionList } from './tui-backend.js';
import type { SessionsPatchParams, SessionsPatchResult } from './gateway/protocol/index.js';

export class EmbeddedTuiBackend implements TuiBackend {
  connection: { url: string };
  onEvent?: (evt: TuiEvent) => void;
  onConnected?: () => void;
  onDisconnected?: (reason: string) => void;
  onGap?: (info: { expected: number; received: number }) => void;

  constructor() {
    this.connection = { url: 'embedded://' };
  }

  start(): void {}
  stop(): void {}
  async sendChat(_opts: ChatSendOptions): Promise<{ runId: string }> {
    return { runId: 'embedded-stub' };
  }
  async abortChat(): Promise<{ ok: boolean; aborted: boolean }> {
    return { ok: true, aborted: false };
  }
  async loadHistory(): Promise<unknown> {
    return [];
  }
  async listSessions(): Promise<TuiSessionList> {
    return { ts: Date.now(), path: 'embedded://', count: 0, sessions: [] };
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
