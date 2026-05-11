// Adapted from openclaw/openclaw (MIT). Original: src/tui/tui-last-session.ts
import { createHash } from "node:crypto";
import path from "node:path";
import { resolveStateDir } from "./config/paths.js";
import { privateFileStore } from "./infra/private-file-store.js";
import { normalizeAgentId, parseAgentSessionKey } from "./routing/session-key.js";
import type { TuiSessionList } from "./tui-backend.js";
import type { SessionScope } from "./tui-types.js";

type LastSessionRecord = {
  sessionKey: string;
  updatedAt: number;
};

type LastSessionStore = Record<string, LastSessionRecord>;

export function resolveTuiLastSessionStatePath(stateDir = resolveStateDir()): string {
  return path.join(stateDir, "tui", "last-session.json");
}

export function buildTuiLastSessionScopeKey(params: {
  connectionUrl: string;
  agentId: string;
  sessionScope: SessionScope;
}): string {
  const agentId = normalizeAgentId(params.agentId);
  const connectionUrl = params.connectionUrl.trim() || "local";
  return createHash("sha256")
    .update(`${params.sessionScope}\n${agentId}\n${connectionUrl}`)
    .digest("hex")
    .slice(0, 32);
}

async function readStore(filePath: string): Promise<LastSessionStore> {
  try {
    const parsed = await privateFileStore(path.dirname(filePath)).readJsonIfExists(
      path.basename(filePath),
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as LastSessionStore)
      : {};
  } catch {
    return {};
  }
}

function normalizeMarker(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isHeartbeatSessionKey(sessionKey: string): boolean {
  return normalizeMarker(sessionKey).endsWith(":heartbeat");
}

export function isHeartbeatLikeTuiSession(session: TuiSessionList["sessions"][number]): boolean {
  if (isHeartbeatSessionKey(session.key)) {
    return true;
  }
  const markers = [
    session.provider,
    session.lastProvider,
    session.lastChannel,
    session.lastTo,
    session.origin?.provider,
    session.origin?.surface,
    session.origin?.label,
  ];
  return markers.some((marker) => normalizeMarker(marker) === "heartbeat");
}

export async function readTuiLastSessionKey(params: {
  scopeKey: string;
  stateDir?: string;
}): Promise<string | null> {
  const store = await readStore(resolveTuiLastSessionStatePath(params.stateDir));
  const value = store[params.scopeKey]?.sessionKey;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function writeTuiLastSessionKey(params: {
  scopeKey: string;
  sessionKey: string;
  stateDir?: string;
}): Promise<void> {
  const sessionKey = params.sessionKey.trim();
  if (!sessionKey || sessionKey === "unknown" || isHeartbeatSessionKey(sessionKey)) {
    return;
  }
  const filePath = resolveTuiLastSessionStatePath(params.stateDir);
  const store = await readStore(filePath);
  store[params.scopeKey] = {
    sessionKey,
    updatedAt: Date.now(),
  };
  await privateFileStore(path.dirname(filePath)).writeJson(path.basename(filePath), store, {
    trailingNewline: true,
  });
}

export function resolveRememberedTuiSessionKey(params: {
  rememberedKey: string | null | undefined;
  currentAgentId: string;
  sessions: TuiSessionList["sessions"];
}): string | null {
  const rememberedKey = params.rememberedKey?.trim();
  if (!rememberedKey) {
    return null;
  }
  if (isHeartbeatSessionKey(rememberedKey)) {
    return null;
  }
  const currentAgentId = normalizeAgentId(params.currentAgentId);
  const parsed = parseAgentSessionKey(rememberedKey);
  if (parsed && normalizeAgentId(parsed.agentId) !== currentAgentId) {
    return null;
  }
  const rememberedRest = parsed?.rest ?? rememberedKey;
  const match = params.sessions.find((session) => {
    if (isHeartbeatLikeTuiSession(session)) {
      return false;
    }
    if (session.key === rememberedKey) {
      return true;
    }
    return parseAgentSessionKey(session.key)?.rest === rememberedRest;
  });
  return match?.key ?? null;
}

// ── nanoclaw-specific: per-agent-group last-session resume ──
//
// Separate, simpler scheme than openclaw's scope-keyed flow above.
// Keyed by agent_group_id so `nclaw <name>` can resume the same session
// on relaunch without going through the in-TUI restoreRememberedSession
// dance. Lives in the same `last-session.json` file under a top-level
// "byAgentGroup" namespace so it doesn't collide with the hash-keyed
// records the openclaw flow writes alongside it.
//
// Both readers tolerate a missing or corrupt file by returning an empty
// store / null; the write path always recreates the file with mode 0600.

const BY_AGENT_GROUP_NAMESPACE = "byAgentGroup";

export type LastSessionByAgentGroup = {
  sessionKey: string;
  sessionId?: string | null;
  lastActive: string;
};

type LastSessionByAgentGroupStore = Record<string, LastSessionByAgentGroup>;

type StoreWithNamespace = LastSessionStore & {
  [BY_AGENT_GROUP_NAMESPACE]?: LastSessionByAgentGroupStore;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readByAgentGroupStore(filePath: string): Promise<LastSessionByAgentGroupStore> {
  const root = (await readStore(filePath)) as StoreWithNamespace;
  const ns = root[BY_AGENT_GROUP_NAMESPACE];
  if (!isPlainObject(ns)) {
    return {};
  }
  return ns as LastSessionByAgentGroupStore;
}

export async function readLastSessionForAgentGroup(params: {
  agentGroupId: string;
  stateDir?: string;
}): Promise<LastSessionByAgentGroup | null> {
  const id = params.agentGroupId.trim();
  if (!id) {
    return null;
  }
  try {
    const ns = await readByAgentGroupStore(resolveTuiLastSessionStatePath(params.stateDir));
    const entry = ns[id];
    if (!entry || typeof entry.sessionKey !== "string" || !entry.sessionKey.trim()) {
      return null;
    }
    return {
      sessionKey: entry.sessionKey.trim(),
      sessionId: typeof entry.sessionId === "string" ? entry.sessionId : null,
      lastActive: typeof entry.lastActive === "string" ? entry.lastActive : "",
    };
  } catch (err) {
    try {
      process.stderr.write(
        `nanoclaw tui: failed to read last-session.json: ${String(err)}\n`,
      );
    } catch {
      // best-effort logging only
    }
    return null;
  }
}

export async function writeLastSessionForAgentGroup(params: {
  agentGroupId: string;
  sessionKey: string;
  sessionId?: string | null;
  stateDir?: string;
}): Promise<void> {
  const id = params.agentGroupId.trim();
  const sessionKey = params.sessionKey.trim();
  if (!id || !sessionKey || sessionKey === "unknown" || isHeartbeatSessionKey(sessionKey)) {
    return;
  }
  const filePath = resolveTuiLastSessionStatePath(params.stateDir);
  // Read the whole store (both schemes share the file) so we don't clobber
  // the scope-keyed records openclaw's flow may have written.
  const root = (await readStore(filePath)) as StoreWithNamespace;
  const ns: LastSessionByAgentGroupStore = isPlainObject(root[BY_AGENT_GROUP_NAMESPACE])
    ? (root[BY_AGENT_GROUP_NAMESPACE] as LastSessionByAgentGroupStore)
    : {};
  ns[id] = {
    sessionKey,
    sessionId: params.sessionId ?? null,
    lastActive: new Date().toISOString(),
  };
  const next: StoreWithNamespace = { ...root, [BY_AGENT_GROUP_NAMESPACE]: ns };
  await privateFileStore(path.dirname(filePath)).writeJson(path.basename(filePath), next, {
    trailingNewline: true,
  });
}
