// Adapted from openclaw/openclaw (MIT). Original: src/tui/tui.ts
import {
  CombinedAutocompleteProvider,
  Container,
  Key,
  Loader,
  matchesKey,
  ProcessTerminal,
  Text,
  TUI,
} from "@mariozechner/pi-tui";
import { resolveAgentIdByWorkspacePath, resolveDefaultAgentId } from "./agents/agent-scope.js";
import { getRuntimeConfig, type OpenClawConfig } from "./config/config.js";
import { registerUncaughtExceptionHandler } from "./infra/unhandled-rejections.js";
import { setConsoleSubsystemFilter } from "./logging/console.js";
import { loggingState } from "./logging/state.js";
import {
  buildAgentMainSessionKey,
  normalizeAgentId,
  normalizeMainKey,
  parseAgentSessionKey,
} from "./routing/session-key.js";
import { normalizeLowercaseStringOrEmpty } from "./shared/string-coerce.js";
import { getSlashCommands } from "./commands.js";
import { ChatLog } from "./components/chat-log.js";
import { CustomEditor } from "./components/custom-editor.js";
import { editorTheme, theme } from "./theme/theme.js";
import type { CliSessionInfo } from "./cli-socket-chat.js";
import type { TuiBackend } from "./tui-backend.js";
import { createCommandHandlers } from "./tui-command-handlers.js";
import { createEventHandlers } from "./tui-event-handlers.js";
import {
  buildTuiLastSessionScopeKey,
  readTuiLastSessionKey,
  resolveRememberedTuiSessionKey,
  writeTuiLastSessionKey,
} from "./tui-last-session.js";
import { createLocalShellRunner } from "./tui-local-shell.js";
import { createOverlayHandlers } from "./tui-overlays.js";
import { createSessionActions } from "./tui-session-actions.js";
import { TUI_SESSION_LOOKUP_LIMIT } from "./tui-session-list-policy.js";
import {
  createEditorSubmitHandler,
  createSubmitBurstCoalescer,
  shouldEnableWindowsGitBashPasteFallback,
} from "./tui-submit.js";
import type {
  AgentSummary,
  SessionInfo,
  SessionScope,
  TuiOptions,
  TuiResult,
  TuiStateAccess,
} from "./tui-types.js";
import { buildWaitingStatusMessage, defaultWaitingPhrases } from "./tui-waiting.js";

export { resolveFinalAssistantText } from "./tui-formatters.js";
export type { TuiOptions } from "./tui-types.js";
export {
  createEditorSubmitHandler,
  createSubmitBurstCoalescer,
  shouldEnableWindowsGitBashPasteFallback,
} from "./tui-submit.js";

type RunTuiOptions = TuiOptions & {
  backend?: TuiBackend;
  config?: OpenClawConfig;
  title?: string;
};

export function resolveTuiSessionKey(params: {
  raw?: string;
  sessionScope: SessionScope;
  currentAgentId: string;
  sessionMainKey: string;
}) {
  const trimmed = (params.raw ?? "").trim();
  if (!trimmed) {
    if (params.sessionScope === "global") {
      return "global";
    }
    return buildAgentMainSessionKey({
      agentId: params.currentAgentId,
      mainKey: params.sessionMainKey,
    });
  }
  if (trimmed === "global" || trimmed === "unknown") {
    return trimmed;
  }
  if (trimmed.startsWith("agent:")) {
    return normalizeLowercaseStringOrEmpty(trimmed);
  }
  return `agent:${params.currentAgentId}:${normalizeLowercaseStringOrEmpty(trimmed)}`;
}

export function resolveInitialTuiAgentId(params: {
  cfg: OpenClawConfig;
  fallbackAgentId: string;
  initialSessionInput?: string;
  cwd?: string;
}) {
  const parsed = parseAgentSessionKey((params.initialSessionInput ?? "").trim());
  if (parsed?.agentId) {
    return normalizeAgentId(parsed.agentId);
  }

  const inferredFromWorkspace = resolveAgentIdByWorkspacePath(
    params.cfg,
    params.cwd ?? process.cwd(),
  );
  if (inferredFromWorkspace) {
    return inferredFromWorkspace;
  }

  return normalizeAgentId(params.fallbackAgentId);
}

export function resolveGatewayDisconnectState(reason?: string): {
  connectionStatus: string;
  activityStatus: string;
  pairingHint?: string;
} {
  const reasonLabel = reason?.trim() ? reason.trim() : "closed";
  return {
    connectionStatus: `disconnected: ${reasonLabel}`,
    activityStatus: "idle",
  };
}

export function createBackspaceDeduper(params?: { dedupeWindowMs?: number; now?: () => number }) {
  const dedupeWindowMs = Math.max(0, Math.floor(params?.dedupeWindowMs ?? 8));
  const now = params?.now ?? (() => Date.now());
  let lastBackspaceAt = -1;

  return (data: string): string => {
    if (data !== "\x08" && !matchesKey(data, Key.backspace)) {
      return data;
    }
    const ts = now();
    if (lastBackspaceAt >= 0 && ts - lastBackspaceAt <= dedupeWindowMs) {
      return "";
    }
    lastBackspaceAt = ts;
    return data;
  };
}

export function isIgnorableTuiStopError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: unknown; syscall?: unknown; message?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const syscall = typeof err.syscall === "string" ? err.syscall : "";
  const message = typeof err.message === "string" ? err.message : "";
  if (code === "EBADF" && syscall === "setRawMode") {
    return true;
  }
  return /setRawMode/i.test(message) && /EBADF/i.test(message);
}

export function stopTuiSafely(stop: () => void): void {
  try {
    stop();
  } catch (error) {
    if (!isIgnorableTuiStopError(error)) {
      throw error;
    }
  }
}

type TerminalLossEmitter = {
  on(event: "close" | "end", listener: () => void): unknown;
  off(event: "close" | "end", listener: () => void): unknown;
};

export function isTuiTerminalLossError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: unknown; message?: unknown; syscall?: unknown };
  const code = typeof err.code === "string" ? err.code : "";
  const message = typeof err.message === "string" ? err.message : "";
  const syscall = typeof err.syscall === "string" ? err.syscall : "";
  if (code === "EIO" || code === "EPIPE") {
    return true;
  }
  return (
    /\b(EIO|EPIPE)\b/i.test(message) && /\b(read|write|TTY|stdin|stdout)\b/i.test(message + syscall)
  );
}

export function installTuiTerminalLossExitHandler(
  requestExit: () => void,
  targets: { stdin?: TerminalLossEmitter; stdout?: TerminalLossEmitter } = {
    stdin: process.stdin,
    stdout: process.stdout,
  },
): () => void {
  let requested = false;
  const requestOnce = (): void => {
    if (requested) {
      return;
    }
    requested = true;
    requestExit();
  };
  const removeUncaughtExceptionHandler = registerUncaughtExceptionHandler((error) => {
    if (!isTuiTerminalLossError(error)) {
      return false;
    }
    requestOnce();
    return true;
  });
  const onClose = (): void => requestOnce();
  targets.stdin?.on("end", onClose);
  targets.stdin?.on("close", onClose);
  targets.stdout?.on("close", onClose);
  return () => {
    removeUncaughtExceptionHandler();
    targets.stdin?.off("end", onClose);
    targets.stdin?.off("close", onClose);
    targets.stdout?.off("close", onClose);
  };
}

export function createDeferredTuiFinish(): {
  requestFinish: () => void;
  setFinish: (finish: () => void) => void;
  clearFinish: () => void;
} {
  let finishTui: (() => void) | null = null;
  let finishRequested = false;
  return {
    requestFinish: () => {
      const finish = finishTui;
      if (finish) {
        finish();
        return;
      }
      finishRequested = true;
    },
    setFinish: (finish) => {
      finishTui = finish;
      if (finishRequested) {
        finish();
      }
    },
    clearFinish: () => {
      finishTui = null;
    },
  };
}

type DrainableTui = {
  stop: () => void;
  terminal?: {
    drainInput?: (maxMs?: number, idleMs?: number) => Promise<void>;
  };
};

export async function drainAndStopTuiSafely(tui: DrainableTui): Promise<void> {
  if (typeof tui.terminal?.drainInput === "function") {
    try {
      await tui.terminal.drainInput();
    } catch {
      // Best-effort only. A failed drain should not skip terminal shutdown.
    }
  }
  stopTuiSafely(() => tui.stop());
}

type CtrlCAction = "clear" | "warn" | "exit";

export function resolveCtrlCAction(params: {
  hasInput: boolean;
  now: number;
  lastCtrlCAt: number;
  exitWindowMs?: number;
}): { action: CtrlCAction; nextLastCtrlCAt: number } {
  const exitWindowMs = Math.max(1, Math.floor(params.exitWindowMs ?? 1000));
  if (params.hasInput) {
    return {
      action: "clear",
      nextLastCtrlCAt: params.now,
    };
  }
  if (params.now - params.lastCtrlCAt <= exitWindowMs) {
    return {
      action: "exit",
      nextLastCtrlCAt: params.lastCtrlCAt,
    };
  }
  return {
    action: "warn",
    nextLastCtrlCAt: params.now,
  };
}

export async function runTui(opts: RunTuiOptions): Promise<TuiResult> {
  // nanoclaw always runs with an injected backend; openclaw's
  // gateway-vs-embedded distinction collapses to a constant for us.
  // Kept as a named flag (rather than inlined `true`) so the various
  // status-string branches read clearly when grepped.
  const isLocalMode = true;
  const config = opts.config ?? getRuntimeConfig();
  const initialSessionInput = (opts.session ?? "").trim();
  let sessionScope: SessionScope = (config.session?.scope ?? "per-sender") as SessionScope;
  let sessionMainKey = normalizeMainKey(config.session?.mainKey);
  let agentDefaultId = resolveDefaultAgentId(config);
  let currentAgentId = resolveInitialTuiAgentId({
    cfg: config,
    fallbackAgentId: agentDefaultId,
    initialSessionInput,
    cwd: process.cwd(),
  });
  let agents: AgentSummary[] = [];
  const agentNames = new Map<string, string>();
  let currentSessionKey = "";
  let initialSessionApplied = false;
  let rememberedSessionApplied = false;
  let currentSessionId: string | null = null;
  let activeChatRunId: string | null = null;
  let pendingOptimisticUserMessage = false;
  let pendingChatRunId: string | null = null;
  let historyLoaded = false;
  let isConnected = false;
  let wasDisconnected = false;
  let toolsExpanded = false;
  let showThinking = false;
  let pairingHintShown = false;
  const localRunIds = new Set<string>();
  const localBtwRunIds = new Set<string>();

  const deliverDefault = opts.deliver ?? false;
  const autoMessage = opts.message?.trim();
  let autoMessageSent = false;
  let sessionInfo: SessionInfo = {};
  let lastCtrlCAt = 0;
  let exitRequested = false;
  let exitResult: TuiResult = { exitReason: "exit" };
  let activityStatus = "idle";
  let connectionStatus = "connecting";
  let statusTimeout: NodeJS.Timeout | null = null;
  let statusTimer: NodeJS.Timeout | null = null;
  let statusStartedAt: number | null = null;
  let lastActivityStatus = activityStatus;

  const state: TuiStateAccess = {
    get agentDefaultId() {
      return agentDefaultId;
    },
    set agentDefaultId(value) {
      agentDefaultId = value;
    },
    get sessionMainKey() {
      return sessionMainKey;
    },
    set sessionMainKey(value) {
      sessionMainKey = value;
    },
    get sessionScope() {
      return sessionScope;
    },
    set sessionScope(value) {
      sessionScope = value;
    },
    get agents() {
      return agents;
    },
    set agents(value) {
      agents = value;
    },
    get currentAgentId() {
      return currentAgentId;
    },
    set currentAgentId(value) {
      currentAgentId = value;
    },
    get currentSessionKey() {
      return currentSessionKey;
    },
    set currentSessionKey(value) {
      currentSessionKey = value;
    },
    get currentSessionId() {
      return currentSessionId;
    },
    set currentSessionId(value) {
      currentSessionId = value;
    },
    get activeChatRunId() {
      return activeChatRunId;
    },
    set activeChatRunId(value) {
      activeChatRunId = value;
    },
    get pendingOptimisticUserMessage() {
      return pendingOptimisticUserMessage;
    },
    set pendingOptimisticUserMessage(value) {
      pendingOptimisticUserMessage = value;
    },
    get pendingChatRunId() {
      return pendingChatRunId;
    },
    set pendingChatRunId(value) {
      pendingChatRunId = value ?? null;
    },
    get historyLoaded() {
      return historyLoaded;
    },
    set historyLoaded(value) {
      historyLoaded = value;
    },
    get sessionInfo() {
      return sessionInfo;
    },
    set sessionInfo(value) {
      sessionInfo = value;
    },
    get initialSessionApplied() {
      return initialSessionApplied;
    },
    set initialSessionApplied(value) {
      initialSessionApplied = value;
    },
    get isConnected() {
      return isConnected;
    },
    set isConnected(value) {
      isConnected = value;
    },
    get autoMessageSent() {
      return autoMessageSent;
    },
    set autoMessageSent(value) {
      autoMessageSent = value;
    },
    get toolsExpanded() {
      return toolsExpanded;
    },
    set toolsExpanded(value) {
      toolsExpanded = value;
    },
    get showThinking() {
      return showThinking;
    },
    set showThinking(value) {
      showThinking = value;
    },
    get connectionStatus() {
      return connectionStatus;
    },
    set connectionStatus(value) {
      connectionStatus = value;
    },
    get activityStatus() {
      return activityStatus;
    },
    set activityStatus(value) {
      activityStatus = value;
    },
    get statusTimeout() {
      return statusTimeout;
    },
    set statusTimeout(value) {
      statusTimeout = value;
    },
    get lastCtrlCAt() {
      return lastCtrlCAt;
    },
    set lastCtrlCAt(value) {
      lastCtrlCAt = value;
    },
  };

  const noteLocalRunId = (runId: string) => {
    if (!runId) {
      return;
    }
    localRunIds.add(runId);
    if (localRunIds.size > 200) {
      const [first] = localRunIds;
      if (first) {
        localRunIds.delete(first);
      }
    }
  };

  const forgetLocalRunId = (runId: string) => {
    localRunIds.delete(runId);
  };

  const isLocalRunId = (runId: string) => localRunIds.has(runId);

  const clearLocalRunIds = () => {
    localRunIds.clear();
  };

  const noteLocalBtwRunId = (runId: string) => {
    if (!runId) {
      return;
    }
    localBtwRunIds.add(runId);
    if (localBtwRunIds.size > 200) {
      const [first] = localBtwRunIds;
      if (first) {
        localBtwRunIds.delete(first);
      }
    }
  };

  const forgetLocalBtwRunId = (runId: string) => {
    localBtwRunIds.delete(runId);
  };

  const isLocalBtwRunId = (runId: string) => localBtwRunIds.has(runId);

  const clearLocalBtwRunIds = () => {
    localBtwRunIds.clear();
  };

  // nanoclaw always passes opts.backend (a CliSocketChatClient). The
  // openclaw EmbeddedTuiBackend / GatewayChatClient branches were removed
  // in Phase 4 cleanup — they have no counterpart on this fork.
  if (!opts.backend) {
    throw new Error('runTui: opts.backend is required (nanoclaw uses CliSocketChatClient)');
  }
  const client: TuiBackend = opts.backend;
  const previousConsoleSubsystemFilter = loggingState.consoleSubsystemFilter
    ? [...loggingState.consoleSubsystemFilter]
    : null;
  setConsoleSubsystemFilter(["__nanoclaw_tui_quiet__"]);

  const tui = new TUI(new ProcessTerminal());
  const dedupeBackspace = createBackspaceDeduper();
  tui.addInputListener((data) => {
    const next = dedupeBackspace(data);
    if (next.length === 0) {
      return { consume: true };
    }
    return { data: next };
  });
  const header = new Text("", 1, 0);
  const statusContainer = new Container();
  const footer = new Text("", 1, 0);
  const chatLog = new ChatLog();
  const editor = new CustomEditor(tui, editorTheme);
  const root = new Container();
  root.addChild(header);
  root.addChild(chatLog);
  root.addChild(statusContainer);
  root.addChild(footer);
  root.addChild(editor);

  const updateAutocompleteProvider = () => {
    editor.setAutocompleteProvider(
      new CombinedAutocompleteProvider(
        getSlashCommands({
          cfg: config,
          local: isLocalMode,
          provider: sessionInfo.modelProvider,
          model: sessionInfo.model,
          thinkingLevels: sessionInfo.thinkingLevels,
        }),
        process.cwd(),
      ),
    );
  };

  tui.addChild(root);
  tui.setFocus(editor);

  const formatSessionKey = (key: string) => {
    if (key === "global" || key === "unknown") {
      return key;
    }
    const parsed = parseAgentSessionKey(key);
    return parsed?.rest ?? key;
  };

  const formatAgentLabel = (id: string) => {
    const name = agentNames.get(id);
    return name ? `${id} (${name})` : id;
  };

  const resolveSessionKey = (raw?: string) => {
    return resolveTuiSessionKey({
      raw,
      sessionScope,
      currentAgentId,
      sessionMainKey,
    });
  };

  currentSessionKey = resolveSessionKey(initialSessionInput);

  const buildLastSessionScopeKeyFor = (sessionKey = currentSessionKey) => {
    const parsed = parseAgentSessionKey(sessionKey);
    return buildTuiLastSessionScopeKey({
      connectionUrl: client.connection.url,
      agentId: parsed?.agentId ?? currentAgentId,
      sessionScope,
    });
  };

  const rememberCurrentSessionKey = (sessionKey: string) => {
    const trimmed = sessionKey.trim();
    if (!trimmed || trimmed === "unknown") {
      return;
    }
    void writeTuiLastSessionKey({
      scopeKey: buildLastSessionScopeKeyFor(trimmed),
      sessionKey: trimmed,
    }).catch(() => undefined);
  };

  const restoreRememberedSession = async () => {
    if (initialSessionInput || rememberedSessionApplied) {
      return;
    }
    rememberedSessionApplied = true;
    const remembered = await readTuiLastSessionKey({
      scopeKey: buildLastSessionScopeKeyFor(),
    });
    const rememberedKey = remembered ? resolveSessionKey(remembered) : null;
    if (!rememberedKey || rememberedKey === currentSessionKey) {
      return;
    }
    const rememberedAgent = parseAgentSessionKey(rememberedKey)?.agentId;
    if (rememberedAgent && normalizeAgentId(rememberedAgent) !== currentAgentId) {
      return;
    }
    const sessions = await client
      .listSessions({
        limit: TUI_SESSION_LOOKUP_LIMIT,
        search: rememberedKey,
        includeGlobal: false,
        includeUnknown: false,
        agentId: currentAgentId,
      })
      .catch(() => null);
    if (!sessions) {
      return;
    }
    const restored = resolveRememberedTuiSessionKey({
      rememberedKey,
      currentAgentId,
      sessions: sessions.sessions,
    });
    if (!restored || restored === currentSessionKey) {
      return;
    }
    currentSessionKey = restored;
    updateHeader();
    updateFooter();
  };

  const updateHeader = () => {
    const agentLabel = formatAgentLabel(currentAgentId);
    const title = opts.title ?? "nanoclaw tui";
    // The openclaw `session <key>` segment was an openclaw scope label
    // (per-sender vs global) — nanoclaw has neither concept, so it
    // rendered the literal "global" with no signal. Dropped from the
    // header; the footer still surfaces the real `sess-…` id via the
    // sessionInfo RPC.
    header.setText(theme.header(`${title} - ${client.connection.url} - agent ${agentLabel}`));
  };

  const busyStates = new Set(["sending", "waiting", "streaming", "running"]);
  let statusText: Text | null = null;
  let statusLoader: Loader | null = null;

  const formatElapsed = (startMs: number) => {
    const totalSeconds = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
    if (totalSeconds < 60) {
      return `${totalSeconds}s`;
    }
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${seconds}s`;
  };

  const ensureStatusText = () => {
    if (statusText) {
      return;
    }
    statusContainer.clear();
    statusLoader?.stop();
    statusLoader = null;
    statusText = new Text("", 1, 0);
    statusContainer.addChild(statusText);
  };

  const ensureStatusLoader = () => {
    if (statusLoader) {
      return;
    }
    statusContainer.clear();
    statusText = null;
    statusLoader = new Loader(
      tui,
      (spinner) => theme.accent(spinner),
      (text) => theme.bold(theme.accentSoft(text)),
      "",
    );
    statusContainer.addChild(statusLoader);
  };

  let waitingTick = 0;
  let waitingTimer: NodeJS.Timeout | null = null;
  let waitingPhrase: string | null = null;

  const updateBusyStatusMessage = () => {
    if (!statusLoader || !statusStartedAt) {
      return;
    }
    const elapsed = formatElapsed(statusStartedAt);

    if (activityStatus === "waiting") {
      waitingTick++;
      statusLoader.setMessage(
        buildWaitingStatusMessage({
          theme,
          tick: waitingTick,
          elapsed,
          connectionStatus,
          phrases: waitingPhrase ? [waitingPhrase] : undefined,
        }),
      );
      return;
    }

    statusLoader.setMessage(`${activityStatus} • ${elapsed} | ${connectionStatus}`);
  };

  const startStatusTimer = () => {
    if (statusTimer) {
      return;
    }
    statusTimer = setInterval(() => {
      if (!busyStates.has(activityStatus)) {
        return;
      }
      updateBusyStatusMessage();
    }, 1000);
  };

  const stopStatusTimer = () => {
    if (!statusTimer) {
      return;
    }
    clearInterval(statusTimer);
    statusTimer = null;
  };

  const startWaitingTimer = () => {
    if (waitingTimer) {
      return;
    }

    // Pick a phrase once per waiting session.
    if (!waitingPhrase) {
      const idx = Math.floor(Math.random() * defaultWaitingPhrases.length);
      waitingPhrase = defaultWaitingPhrases[idx] ?? defaultWaitingPhrases[0] ?? "waiting";
    }

    waitingTick = 0;

    waitingTimer = setInterval(() => {
      if (activityStatus !== "waiting") {
        return;
      }
      updateBusyStatusMessage();
    }, 120);
  };

  const stopWaitingTimer = () => {
    if (!waitingTimer) {
      return;
    }
    clearInterval(waitingTimer);
    waitingTimer = null;
    waitingPhrase = null;
  };

  const renderStatus = () => {
    const isBusy = busyStates.has(activityStatus);
    if (isBusy) {
      if (!statusStartedAt || lastActivityStatus !== activityStatus) {
        statusStartedAt = Date.now();
      }
      ensureStatusLoader();
      if (activityStatus === "waiting") {
        stopStatusTimer();
        startWaitingTimer();
      } else {
        stopWaitingTimer();
        startStatusTimer();
      }
      updateBusyStatusMessage();
    } else {
      statusStartedAt = null;
      stopStatusTimer();
      stopWaitingTimer();
      statusLoader?.stop();
      statusLoader = null;
      ensureStatusText();
      const text = activityStatus ? `${connectionStatus} | ${activityStatus}` : connectionStatus;
      statusText?.setText(theme.dim(text));
    }
    lastActivityStatus = activityStatus;
  };

  const setConnectionStatus = (text: string, ttlMs?: number) => {
    connectionStatus = text;
    renderStatus();
    if (statusTimeout) {
      clearTimeout(statusTimeout);
    }
    if (ttlMs && ttlMs > 0) {
      statusTimeout = setTimeout(() => {
        connectionStatus = isConnected
          ? isLocalMode
            ? "local ready"
            : "connected"
          : isLocalMode
            ? "local stopped"
            : "disconnected";
        renderStatus();
      }, ttlMs);
    }
  };

  const setActivityStatus = (text: string) => {
    activityStatus = text;
    renderStatus();
  };

  const withTuiSuspended = async <T>(work: () => Promise<T>): Promise<T> => {
    await drainAndStopTuiSafely(tui);
    if (isLocalMode) {
      setConsoleSubsystemFilter(previousConsoleSubsystemFilter);
    }
    try {
      return await work();
    } finally {
      if (isLocalMode) {
        setConsoleSubsystemFilter(["__nanoclaw_tui_quiet__"]);
      }
      tui.start();
      tui.setFocus(editor);
      updateHeader();
      updateFooter();
      tui.requestRender(true);
    }
  };

  // nanoclaw delegates credential management to OneCLI (server-side
  // gateway with allow-listed secret injection); there's no in-process
  // /auth login flow. Keep `runAuthFlow` undefined so the /auth case
  // surfaces "auth flow unavailable" in tui-command-handlers.
  const runAuthFlow: undefined = undefined;

  const updateFooter = () => {
    // Footer's "session" field: prefer the real server-side sess-id from
    // sessionInfo (populated by the sessionInfo RPC); fall back to the
    // openclaw session-key only when it's something meaningful (not the
    // placeholder "global" or "unknown" sentinels).
    const realSessionId = currentSessionId ?? null;
    const keyLabel = formatSessionKey(currentSessionKey);
    const sessionLabel =
      realSessionId ??
      (keyLabel === "global" || keyLabel === "unknown" ? null : keyLabel);
    const agentLabel = formatAgentLabel(currentAgentId);
    const modelLabel = sessionInfo.model
      ? sessionInfo.modelProvider
        ? `${sessionInfo.modelProvider}/${sessionInfo.model}`
        : sessionInfo.model
      : null;
    // Token counts dropped: nanoclaw doesn't track per-session token usage
    // (no columns in session_state / messages_out), so formatTokens always
    // rendered "tokens ?". See PROTOCOL.md re: sessionInfo's future fields.
    const think = sessionInfo.thinkingLevel ?? "off";
    const fast = sessionInfo.fastMode === true;
    const verbose = sessionInfo.verboseLevel ?? "off";
    const reasoning = sessionInfo.reasoningLevel ?? "off";
    const reasoningLabel =
      reasoning === "on" ? "reasoning" : reasoning === "stream" ? "reasoning:stream" : null;
    const footerParts = [
      `agent ${agentLabel}`,
      sessionLabel ? `session ${sessionLabel}` : null,
      modelLabel,
      think !== "off" ? `think ${think}` : null,
      fast ? "fast" : null,
      verbose !== "off" ? `verbose ${verbose}` : null,
      reasoningLabel,
    ].filter(Boolean);
    footer.setText(theme.dim(footerParts.join(" | ")));
  };

  const { openOverlay, closeOverlay } = createOverlayHandlers(tui, editor);
  const btw = {
    showResult: (params: { question: string; text: string; isError?: boolean }) => {
      chatLog.showBtw(params);
    },
    clear: () => {
      chatLog.dismissBtw();
    },
  };

  const initialSessionAgentId = (() => {
    if (!initialSessionInput) {
      return null;
    }
    const parsed = parseAgentSessionKey(initialSessionInput);
    return parsed ? normalizeAgentId(parsed.agentId) : null;
  })();

  const sessionActions = createSessionActions({
    client,
    chatLog,
    btw,
    tui,
    opts,
    state,
    agentNames,
    initialSessionInput,
    initialSessionAgentId,
    resolveSessionKey,
    updateHeader,
    updateFooter,
    updateAutocompleteProvider,
    setActivityStatus,
    clearLocalRunIds,
    rememberSessionKey: rememberCurrentSessionKey,
  });
  const {
    refreshAgents,
    refreshSessionInfo,
    applySessionInfoFromPatch,
    loadHistory,
    setSession,
    abortActive,
  } = sessionActions;

  const {
    handleChatEvent,
    handleAgentEvent,
    handleBtwEvent,
    pauseStreamingWatchdog,
    reconnectStreamingWatchdog,
  } = createEventHandlers({
    chatLog,
    btw,
    tui,
    state,
    localMode: isLocalMode,
    setActivityStatus,
    refreshSessionInfo,
    loadHistory,
    noteLocalRunId,
    isLocalRunId,
    forgetLocalRunId,
    clearLocalRunIds,
    isLocalBtwRunId,
    forgetLocalBtwRunId,
    clearLocalBtwRunIds,
  });

  const deferredFinish = createDeferredTuiFinish();
  const requestExit = (result?: Partial<TuiResult>) => {
    if (exitRequested) {
      return;
    }
    exitRequested = true;
    exitResult = {
      exitReason: result?.exitReason ?? "exit",
    };
    client.stop();
    void drainAndStopTuiSafely(tui)
      .catch((err) => {
        if (!isTuiTerminalLossError(err)) {
          try {
            process.stderr.write(`nanoclaw tui shutdown failed: ${String(err)}\n`);
          } catch {
            // Best effort only; exit must still complete.
          }
        }
      })
      .finally(() => {
        deferredFinish.requestFinish();
      });
  };
  const exitAwareClient = client as TuiBackend & {
    setRequestExitHandler?: (handler: () => void) => void;
  };
  exitAwareClient.setRequestExitHandler?.(() => requestExit());

  const { handleCommand, sendMessage, openModelSelector, openAgentSelector, openSessionSelector } =
    createCommandHandlers({
      client,
      chatLog,
      tui,
      opts,
      state,
      deliverDefault,
      openOverlay,
      closeOverlay,
      refreshSessionInfo,
      applySessionInfoFromPatch,
      loadHistory,
      setSession,
      refreshAgents,
      abortActive,
      setActivityStatus,
      formatSessionKey,
      updateFooter,
      noteLocalRunId,
      noteLocalBtwRunId,
      forgetLocalRunId,
      forgetLocalBtwRunId,
      runAuthFlow,
      requestExit,
    });

  const { runLocalShellLine } = createLocalShellRunner({
    chatLog,
    tui,
    openOverlay,
    closeOverlay,
  });
  updateAutocompleteProvider();
  const submitHandler = createEditorSubmitHandler({
    editor,
    handleCommand,
    sendMessage,
    handleBangLine: runLocalShellLine,
  });
  editor.onSubmit = createSubmitBurstCoalescer({
    submit: submitHandler,
    enabled: shouldEnableWindowsGitBashPasteFallback(),
  });

  editor.onEscape = () => {
    if (chatLog.hasVisibleBtw()) {
      chatLog.dismissBtw();
      tui.requestRender();
      return;
    }
    void abortActive();
  };
  const handleCtrlC = () => {
    const now = Date.now();
    const decision = resolveCtrlCAction({
      hasInput: editor.getText().trim().length > 0,
      now,
      lastCtrlCAt,
    });
    lastCtrlCAt = decision.nextLastCtrlCAt;
    if (decision.action === "clear") {
      editor.setText("");
      setActivityStatus("cleared input; press ctrl+c again to exit");
      tui.requestRender();
      return;
    }
    if (decision.action === "exit") {
      requestExit();
      return;
    }
    setActivityStatus("press ctrl+c again to exit");
    tui.requestRender();
  };
  editor.onCtrlC = () => {
    handleCtrlC();
  };
  editor.onCtrlD = () => {
    requestExit();
  };
  editor.onCtrlO = () => {
    toolsExpanded = !toolsExpanded;
    chatLog.setToolsExpanded(toolsExpanded);
    setActivityStatus(toolsExpanded ? "tools expanded" : "tools collapsed");
    tui.requestRender();
  };
  editor.onCtrlL = () => {
    void openModelSelector();
  };
  editor.onCtrlG = () => {
    void openAgentSelector();
  };
  editor.onCtrlP = () => {
    void openSessionSelector();
  };
  editor.onCtrlT = () => {
    showThinking = !showThinking;
    void loadHistory();
  };

  tui.addInputListener((data) => {
    if (!chatLog.hasVisibleBtw()) {
      return undefined;
    }
    if (editor.getText().length > 0) {
      return undefined;
    }
    if (matchesKey(data, "enter")) {
      chatLog.dismissBtw();
      tui.requestRender();
      return { consume: true };
    }
    return undefined;
  });

  client.onEvent = (evt) => {
    if (evt.event === "chat") {
      handleChatEvent(evt.payload);
    }
    if (evt.event === "chat.side_result") {
      handleBtwEvent(evt.payload);
    }
    if (evt.event === "agent") {
      handleAgentEvent(evt.payload);
    }
  };

  // ── Footer poller (sessionInfo RPC) ──────────────────────────────────
  // Periodic refresh of model + agentProvider + sessionId so the footer
  // renders real values instead of "unknown | tokens ?". The host does not
  // track per-session token usage today, so this currently only fills
  // model/agentProvider — tokens stay unknown (formatTokens renders that
  // as "tokens ?", deliberately, per PROTOCOL.md). Polls while connected
  // only; backs off to 30s after an RPC error so a transient host hiccup
  // doesn't tight-loop the socket.
  const SESSION_INFO_POLL_MS = 5000;
  const SESSION_INFO_BACKOFF_MS = 30000;
  type SessionInfoCapableClient = TuiBackend & {
    sessionInfo?: (opts: {
      agentGroupId: string;
      sessionId?: string | null;
    }) => Promise<CliSessionInfo>;
  };
  const sessionInfoClient = client as SessionInfoCapableClient;
  let sessionInfoTimer: NodeJS.Timeout | null = null;
  let sessionInfoInflight = false;
  const stopSessionInfoPoll = () => {
    if (sessionInfoTimer) {
      clearTimeout(sessionInfoTimer);
      sessionInfoTimer = null;
    }
  };
  const scheduleNextSessionInfoPoll = (delayMs: number) => {
    stopSessionInfoPoll();
    if (!isConnected || exitRequested) {
      return;
    }
    sessionInfoTimer = setTimeout(() => {
      sessionInfoTimer = null;
      void runSessionInfoPoll();
    }, delayMs);
  };
  const applyCliSessionInfo = (info: CliSessionInfo) => {
    const next = { ...sessionInfo };
    let changed = false;
    if (info.model && info.model !== next.model) {
      next.model = info.model;
      changed = true;
    }
    if (info.agentProvider && info.agentProvider !== next.modelProvider) {
      next.modelProvider = info.agentProvider;
      changed = true;
    }
    if (info.sessionId && info.sessionId !== currentSessionId) {
      currentSessionId = info.sessionId;
    }
    if (changed) {
      sessionInfo = next;
      updateFooter();
      tui.requestRender();
    }
  };
  const runSessionInfoPoll = async () => {
    if (sessionInfoInflight || !isConnected || exitRequested) {
      return;
    }
    if (typeof sessionInfoClient.sessionInfo !== "function") {
      // Backend doesn't support the RPC (older client). Don't reschedule —
      // the footer will keep its initial unknown/blank state, which matches
      // what we'd render anyway.
      return;
    }
    if (!currentAgentId) {
      scheduleNextSessionInfoPoll(SESSION_INFO_POLL_MS);
      return;
    }
    sessionInfoInflight = true;
    try {
      const info = await sessionInfoClient.sessionInfo({
        agentGroupId: currentAgentId,
        sessionId: currentSessionId,
      });
      applyCliSessionInfo(info);
      scheduleNextSessionInfoPoll(SESSION_INFO_POLL_MS);
    } catch {
      // Back off on errors so a host hiccup doesn't tight-loop. The TUI
      // intentionally swallows the error rather than surfacing it in the
      // chat log — the footer just keeps stale-or-blank values until the
      // next successful poll.
      scheduleNextSessionInfoPoll(SESSION_INFO_BACKOFF_MS);
    } finally {
      sessionInfoInflight = false;
    }
  };

  client.onConnected = () => {
    isConnected = true;
    pairingHintShown = false;
    const reconnected = wasDisconnected;
    wasDisconnected = false;
    if (reconnected) {
      reconnectStreamingWatchdog();
    }
    setConnectionStatus(isLocalMode ? "local ready" : "connected");
    void (async () => {
      await refreshAgents();
      await restoreRememberedSession();
      updateHeader();
      await loadHistory();
      setConnectionStatus(
        isLocalMode ? "local ready" : reconnected ? "gateway reconnected" : "gateway connected",
        4000,
      );
      tui.requestRender();
      if (!autoMessageSent && autoMessage) {
        autoMessageSent = true;
        await sendMessage(autoMessage);
      }
      updateFooter();
      tui.requestRender();
      // Kick off the footer poll. First tick runs immediately, subsequent
      // ones every SESSION_INFO_POLL_MS until disconnect.
      void runSessionInfoPoll();
    })().catch((err) => {
      chatLog.addSystem(`startup failed: ${String(err)}`);
      setConnectionStatus("startup failed", 5000);
      tui.requestRender();
    });
  };

  client.onDisconnected = (reason) => {
    isConnected = false;
    wasDisconnected = true;
    historyLoaded = false;
    stopSessionInfoPoll();
    pauseStreamingWatchdog();
    const disconnectState = isLocalMode
      ? {
          connectionStatus: `local runtime stopped${reason ? `: ${reason}` : ""}`,
          activityStatus: "idle",
          pairingHint: undefined,
        }
      : resolveGatewayDisconnectState(reason);
    setConnectionStatus(disconnectState.connectionStatus, 5000);
    setActivityStatus(disconnectState.activityStatus);
    if (disconnectState.pairingHint && !pairingHintShown) {
      pairingHintShown = true;
      chatLog.addSystem(disconnectState.pairingHint);
    }
    updateFooter();
    tui.requestRender();
  };

  client.onGap = (info) => {
    setConnectionStatus(`event gap: expected ${info.expected}, got ${info.received}`, 5000);
    tui.requestRender();
  };

  updateHeader();
  setConnectionStatus(isLocalMode ? "starting local runtime" : "connecting");
  updateFooter();
  const sigintHandler = () => {
    handleCtrlC();
  };
  const sigtermHandler = () => {
    requestExit();
  };
  process.on("SIGINT", sigintHandler);
  process.on("SIGTERM", sigtermHandler);
  let cleanupTerminalLossHandler: (() => void) | null = installTuiTerminalLossExitHandler(() =>
    requestExit(),
  );
  tui.start();
  client.start();
  await new Promise<void>((resolve) => {
    const finish = () => {
      if (isLocalMode) {
        setConsoleSubsystemFilter(previousConsoleSubsystemFilter);
      }
      cleanupTerminalLossHandler?.();
      cleanupTerminalLossHandler = null;
      process.removeListener("SIGINT", sigintHandler);
      process.removeListener("SIGTERM", sigtermHandler);
      process.removeListener("exit", finish);
      deferredFinish.clearFinish();
      resolve();
    };
    process.once("exit", finish);
    deferredFinish.setFinish(finish);
  });
  return exitResult;
}
