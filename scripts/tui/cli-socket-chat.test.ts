/**
 * Integration tests for the CliSocketChatClient backend.
 *
 * Spins up the real cli channel adapter (same pattern as src/channels/cli.test.ts)
 * over a tmp socket, then drives a CliSocketChatClient against it. Pins the
 * Phase 2 behavior: listAgents/listSessions RPC mapping into TUI shapes, and
 * sendChat → chat envelope → ChatEvent translation.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CliSocketChatClient } from './cli-socket-chat.js';
import type { TuiEvent } from './tui-backend.js';

const TEST_DIR = '/tmp/nanoclaw-test-tui-backend';

vi.mock('../../src/config.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/config.js')>('../../src/config.js');
  return { ...actual, DATA_DIR: TEST_DIR };
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function startCliAdapter(): Promise<void> {
  await import('../../src/channels/cli.js');
  const { initChannelAdapters } = await import('../../src/channels/channel-registry.js');
  await initChannelAdapters(() => ({
    onInbound: () => {},
    onInboundEvent: () => {},
    onMetadata: () => {},
    onAction: () => {},
  }));
}

async function seedDb(): Promise<void> {
  const { initTestDb, runMigrations, createAgentGroup, createSession } = await import('../../src/db/index.js');
  const db = initTestDb();
  runMigrations(db);
  const now = new Date().toISOString();
  createAgentGroup({ id: 'ag-tui-1', name: 'Nando', folder: 'nando', agent_provider: null, created_at: now });
  createAgentGroup({ id: 'ag-tui-2', name: 'Fitness', folder: 'fitness', agent_provider: null, created_at: now });
  createSession({
    id: 'sess-tui-1',
    agent_group_id: 'ag-tui-1',
    messaging_group_id: null,
    thread_id: null,
    agent_provider: null,
    status: 'active',
    container_status: 'idle',
    last_active: now,
    created_at: now,
  });
}

async function newConnectedClient(): Promise<CliSocketChatClient> {
  const sockPath = path.join(TEST_DIR, 'cli.sock');
  const client = new CliSocketChatClient(sockPath);
  await new Promise<void>((resolve) => {
    client.onConnected = () => resolve();
    client.start();
  });
  return client;
}

describe('CliSocketChatClient (Phase 2)', () => {
  beforeEach(async () => {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });
    await seedDb();
    await startCliAdapter();
  });

  afterEach(async () => {
    const { teardownChannelAdapters } = await import('../../src/channels/channel-registry.js');
    await teardownChannelAdapters();
    const { closeDb } = await import('../../src/db/index.js');
    closeDb();
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
  });

  it('listAgents() shapes RPC result into TuiAgentsList', async () => {
    const client = await newConnectedClient();
    try {
      const list = await client.listAgents();
      expect(list.scope).toBe('global');
      expect(list.mainKey).toBe('_main');
      expect(list.defaultId).toMatch(/^ag-tui-/);
      expect(list.agents.length).toBe(2);
      expect(list.agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'ag-tui-1', name: 'Nando' }),
          expect.objectContaining({ id: 'ag-tui-2', name: 'Fitness' }),
        ]),
      );
    } finally {
      client.stop();
    }
  });

  it('listSessions() shapes RPC result into TuiSessionList', async () => {
    const client = await newConnectedClient();
    try {
      const list = await client.listSessions({ agentGroupId: 'ag-tui-1' });
      expect(list.count).toBe(1);
      expect(list.sessions[0].key).toBe('sess-tui-1');
      expect(list.sessions[0].sessionId).toBe('sess-tui-1');
    } finally {
      client.stop();
    }
  });

  it('listSessions() with no agentGroupId returns empty without RPC', async () => {
    const client = await newConnectedClient();
    try {
      const list = await client.listSessions();
      expect(list.count).toBe(0);
      expect(list.sessions.length).toBe(0);
    } finally {
      client.stop();
    }
  });

  it('rejects rpc when called before connect', async () => {
    const sockPath = path.join(TEST_DIR, 'cli.sock');
    const client = new CliSocketChatClient(sockPath);
    await expect(client.listAgents()).rejects.toThrow(/not connected/);
  });

  it('rpc rejects when an unknown RPC is requested', async () => {
    const client = await newConnectedClient();
    try {
      // Reach into the private rpc to exercise the rpc.error path.
      await expect((client as unknown as { rpc: (n: string, a: object) => Promise<unknown> }).rpc('doesNotExist', {})).rejects.toThrow(/unknown rpc/);
    } finally {
      client.stop();
    }
  });

  it('sendChat write triggers a chat envelope which surfaces as a ChatEvent', async () => {
    const client = await newConnectedClient();
    const events: TuiEvent[] = [];
    client.onEvent = (evt) => {
      events.push(evt);
    };
    try {
      const { runId } = await client.sendChat({
        sessionKey: 'ag-tui-1/_main',
        message: 'ping',
        runId: 'run-test-1',
      });
      expect(runId).toBe('run-test-1');
      // Give the adapter time to claim the chat slot from our writer.
      await sleep(50);

      // Simulate a host-side reply. We invoke the adapter's deliver() directly,
      // which writes a {event:'chat',payload:{text:'pong'}} envelope back to
      // the connected client.
      const { getChannelAdapter } = await import('../../src/channels/channel-registry.js');
      const adapter = getChannelAdapter('cli');
      expect(adapter).toBeDefined();
      await adapter!.deliver('local', null, { kind: 'chat', content: { text: 'pong' } });
      await sleep(80);

      const chatEvts = events.filter((e) => e.event === 'chat');
      expect(chatEvts.length).toBe(1);
      const payload = chatEvts[0].payload as Record<string, unknown>;
      expect(payload).toMatchObject({
        sessionKey: 'ag-tui-1/_main',
        runId: 'run-test-1',
        state: 'final',
        message: { content: 'pong' },
      });
    } finally {
      client.stop();
      await sleep(20);
    }
  });

  it('start() awaits claim_chat before firing onConnected', async () => {
    // claim_chat is the slot-claim primitive — onConnected must not fire
    // until the server has ack'd, otherwise the TUI would send routed frames
    // before holding the slot and miss replies.
    const sockPath = path.join(TEST_DIR, 'cli.sock');
    const client = new CliSocketChatClient(sockPath);
    let onConnectedFired = false;
    let chatAckArrived = false;

    // Hook the underlying socket-message stream to verify claim_chat was sent.
    const rawWrites: string[] = [];
    const origStart = client.start.bind(client);
    client.start = () => {
      origStart();
      const sock = (client as unknown as { socket: { write: (s: string) => void } | null }).socket;
      if (sock) {
        const origWrite = sock.write;
        sock.write = ((data: string) => {
          rawWrites.push(typeof data === 'string' ? data : String(data));
          return origWrite.call(sock, data);
        }) as typeof sock.write;
      }
    };
    client.onConnected = () => {
      onConnectedFired = true;
    };

    await new Promise<void>((resolve) => {
      const interval = setInterval(() => {
        if (onConnectedFired) {
          chatAckArrived = rawWrites.some((w) => w.includes('claim_chat'));
          clearInterval(interval);
          resolve();
        }
      }, 20);
      client.start();
    });

    expect(chatAckArrived).toBe(true);
    client.stop();
    await sleep(20);
  });

  it('sendChat with target writes a routed frame (to/reply_to/senderId)', async () => {
    const sockPath = path.join(TEST_DIR, 'cli.sock');
    const client = new CliSocketChatClient(sockPath, {
      target: { channelType: 'cli', platformId: 'local-nando', threadId: null },
      senderId: 'telegram:42',
    });
    await new Promise<void>((resolve) => {
      client.onConnected = () => resolve();
      client.start();
    });

    // Intercept the socket write to grab the routed frame.
    const sock = (client as unknown as { socket: NodeJS.WritableStream }).socket;
    const writes: string[] = [];
    const origWrite = sock.write.bind(sock);
    (sock as unknown as { write: (data: string) => boolean }).write = (data) => {
      writes.push(data);
      return origWrite(data);
    };

    try {
      await client.sendChat({ sessionKey: 'ag-nando/_main', message: 'ping', runId: 'r-routed' });
      await sleep(30);

      const routed = writes
        .map((w) => w.trim())
        .map((w) => {
          try { return JSON.parse(w); } catch { return null; }
        })
        .find((p) => p && p.text === 'ping');

      expect(routed).toBeDefined();
      expect(routed.to).toEqual({ channelType: 'cli', platformId: 'local-nando', threadId: null });
      expect(routed.reply_to).toEqual({ channelType: 'cli', platformId: 'local', threadId: null });
      expect(routed.sender).toBe('cli');
      expect(routed.senderId).toBe('telegram:42');
    } finally {
      client.stop();
      await sleep(20);
    }
  });

  it('listAgents() uses constructor defaultAgentId when set', async () => {
    const sockPath = path.join(TEST_DIR, 'cli.sock');
    const client = new CliSocketChatClient(sockPath, { defaultAgentId: 'ag-tui-2' });
    await new Promise<void>((resolve) => {
      client.onConnected = () => resolve();
      client.start();
    });
    try {
      const list = await client.listAgents();
      expect(list.defaultId).toBe('ag-tui-2');
    } finally {
      client.stop();
      await sleep(20);
    }
  });

  it('chat envelope arriving without a pending sendChat is dropped', async () => {
    const client = await newConnectedClient();
    const events: TuiEvent[] = [];
    client.onEvent = (evt) => {
      events.push(evt);
    };
    try {
      // Open a separate writer (admin-style routed frame) to claim the chat
      // slot via plain text, then deliver. Our `client` never called sendChat,
      // so no event should fire on its onEvent.
      // Easier: just deliver — but deliver requires a connected client; ours
      // counts. So we deliver and verify no event surfaces because lastSendChat
      // is null.
      const { getChannelAdapter } = await import('../../src/channels/channel-registry.js');
      const adapter = getChannelAdapter('cli');
      // Need to claim the chat slot first by sending a plain-text frame from
      // some client. The TUI client itself is the only connected one here, so
      // poke it via its private write method to claim the slot without using
      // sendChat (which would set lastSendChat).
      (client as unknown as { write: (o: unknown) => void }).write({ text: 'claim-no-track' });
      await sleep(50);
      await adapter!.deliver('local', null, { kind: 'chat', content: { text: 'unsolicited' } });
      await sleep(50);
      const chatEvts = events.filter((e) => e.event === 'chat');
      expect(chatEvts.length).toBe(0);
    } finally {
      client.stop();
      await sleep(20);
    }
  });
});
