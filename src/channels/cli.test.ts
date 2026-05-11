/**
 * Tests for the CLI channel adapter — wire format contract.
 *
 * Pins the `{event, payload}` envelope on outbound and the chat-slot supersede
 * behavior. The TUI port (`scripts/tui/`) and `scripts/chat.ts` rely on this
 * contract; breaking it without intent should fail here.
 */
import fs from 'fs';
import net from 'net';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TEST_DIR = '/tmp/nanoclaw-test-cli';

vi.mock('../config.js', async () => {
  const actual = await vi.importActual<typeof import('../config.js')>('../config.js');
  return { ...actual, DATA_DIR: TEST_DIR };
});

function sockPath(): string {
  return path.join(TEST_DIR, 'cli.sock');
}

function connectClient(): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(sockPath());
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}

function collectLines(socket: net.Socket): string[] {
  const lines: string[] = [];
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) lines.push(line);
    }
  });
  return lines;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function startCliAdapter(): Promise<void> {
  await import('./cli.js'); // self-registers
  const { initChannelAdapters } = await import('./channel-registry.js');
  await initChannelAdapters(() => ({
    onInbound: () => {},
    onInboundEvent: () => {},
    onMetadata: () => {},
    onAction: () => {},
  }));
}

describe('cli channel wire format', () => {
  beforeEach(() => {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });
  });

  afterEach(async () => {
    const { teardownChannelAdapters } = await import('./channel-registry.js');
    await teardownChannelAdapters();
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
  });

  it('wraps deliver() text in {event, payload} envelope', async () => {
    await startCliAdapter();

    const { getChannelAdapter } = await import('./channel-registry.js');

    const client = await connectClient();
    const lines = collectLines(client);

    // Claim the chat slot — deliver() only writes when a chat client is connected.
    client.write(JSON.stringify({ text: 'ping' }) + '\n');
    await sleep(50);

    const adapter = getChannelAdapter('cli');
    expect(adapter).toBeDefined();
    await adapter!.deliver('local', null, { kind: 'chat', content: { text: 'pong' } });
    await sleep(50);

    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.some((p) => p.event === 'chat' && p.payload?.text === 'pong')).toBe(true);

    client.end();
  });

  it('chat-slot supersede: second chat client evicts first with notice', async () => {
    await startCliAdapter();

    const a = await connectClient();
    const aLines = collectLines(a);
    a.write(JSON.stringify({ text: 'first' }) + '\n');
    await sleep(50);

    const b = await connectClient();
    b.write(JSON.stringify({ text: 'second' }) + '\n');
    await sleep(50);

    expect(aLines.some((l) => l.includes('superseded'))).toBe(true);

    a.end();
    b.end();
  });

  it('deliver(local-<folder>, …) routes to the connected chat client', async () => {
    await startCliAdapter();

    const { getChannelAdapter } = await import('./channel-registry.js');

    const client = await connectClient();
    const lines = collectLines(client);

    // Claim the chat slot via RPC (no plain-chat noise).
    client.write(JSON.stringify({ rpc: 'claim_chat', id: 'rcl' }) + '\n');
    await sleep(50);

    const adapter = getChannelAdapter('cli');
    expect(adapter).toBeDefined();
    // Per-agent platform IDs are routing aliases — the cli socket is
    // single-client, so they all reach the same terminal.
    await adapter!.deliver('local-telegram_main', null, { kind: 'chat', content: { text: 'pong-routed' } });
    await sleep(60);

    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.some((p) => p.event === 'chat' && p.payload?.text === 'pong-routed')).toBe(true);

    client.end();
  });

  it('deliver(vault-cron, …) is dropped (non-local platform ID)', async () => {
    await startCliAdapter();

    const { getChannelAdapter } = await import('./channel-registry.js');

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'claim_chat', id: 'rcv' }) + '\n');
    await sleep(50);

    const adapter = getChannelAdapter('cli');
    await adapter!.deliver('vault-cron', null, { kind: 'chat', content: { text: 'should-not-arrive' } });
    await sleep(50);

    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.some((p) => p.event === 'chat' && p.payload?.text === 'should-not-arrive')).toBe(false);

    client.end();
  });
});

describe('cli channel RPC', () => {
  beforeEach(async () => {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
    fs.mkdirSync(TEST_DIR, { recursive: true });

    const { initTestDb, runMigrations, createAgentGroup, createSession } = await import('../db/index.js');
    const db = initTestDb();
    runMigrations(db);

    const now = new Date().toISOString();
    createAgentGroup({ id: 'ag-rpc-1', name: 'Nando', folder: 'nando', agent_provider: null, created_at: now });
    createAgentGroup({ id: 'ag-rpc-2', name: 'Fitness', folder: 'fitness', agent_provider: null, created_at: now });
    createSession({
      id: 'sess-rpc-1',
      agent_group_id: 'ag-rpc-1',
      messaging_group_id: null,
      thread_id: null,
      agent_provider: null,
      status: 'active',
      container_status: 'idle',
      last_active: now,
      created_at: now,
    });
  });

  afterEach(async () => {
    const { teardownChannelAdapters } = await import('./channel-registry.js');
    await teardownChannelAdapters();
    const { closeDb } = await import('../db/index.js');
    closeDb();
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true });
  });

  it('listAgents RPC returns wired agent groups', async () => {
    await startCliAdapter();

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'listAgents', id: 'r1' }) + '\n');
    await sleep(80);

    const reply = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'r1');
    expect(reply).toBeDefined();
    expect(reply.event).toBe('rpc.result');
    expect(Array.isArray(reply.payload)).toBe(true);
    expect(reply.payload).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ag-rpc-1', name: 'Nando', folder: 'nando' }),
        expect.objectContaining({ id: 'ag-rpc-2', name: 'Fitness', folder: 'fitness' }),
      ]),
    );

    client.end();
  });

  it('listSessions RPC returns sessions for the requested agent group', async () => {
    await startCliAdapter();

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'listSessions', id: 'r2', agentGroupId: 'ag-rpc-1' }) + '\n');
    await sleep(80);

    const reply = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'r2');
    expect(reply).toBeDefined();
    expect(reply.event).toBe('rpc.result');
    expect(Array.isArray(reply.payload)).toBe(true);
    expect(reply.payload).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'sess-rpc-1', agent_group_id: 'ag-rpc-1' })]),
    );

    client.end();
  });

  it('sessionInfo RPC returns sessionId/model/lastActive for the latest session', async () => {
    const { createContainerConfig } = await import('../db/index.js');
    const cfgNow = new Date().toISOString();
    createContainerConfig({
      agent_group_id: 'ag-rpc-1',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      effort: null,
      image_tag: null,
      assistant_name: null,
      max_messages_per_prompt: null,
      skills: '"all"',
      mcp_servers: '{}',
      packages_apt: '[]',
      packages_npm: '[]',
      additional_mounts: '[]',
      cli_scope: 'group',
      updated_at: cfgNow,
    });

    await startCliAdapter();

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'sessionInfo', id: 'rsi', agentGroupId: 'ag-rpc-1' }) + '\n');
    await sleep(80);

    const reply = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'rsi');
    expect(reply).toBeDefined();
    expect(reply.event).toBe('rpc.result');
    expect(reply.payload).toEqual(
      expect.objectContaining({
        sessionId: 'sess-rpc-1',
        model: 'claude-sonnet-4-6',
        agentProvider: 'claude',
        lastActive: expect.any(String),
      }),
    );

    client.end();
  });

  it('sessionInfo RPC returns null fields when agent group has no sessions', async () => {
    await startCliAdapter();

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'sessionInfo', id: 'rsi2', agentGroupId: 'ag-rpc-2' }) + '\n');
    await sleep(80);

    const reply = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'rsi2');
    expect(reply).toBeDefined();
    expect(reply.event).toBe('rpc.result');
    expect(reply.payload).toEqual(
      expect.objectContaining({
        sessionId: null,
        lastActive: null,
      }),
    );

    client.end();
  });

  it('sessionInfo RPC errors when agentGroupId is missing', async () => {
    await startCliAdapter();

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'sessionInfo', id: 'rsi3' }) + '\n');
    await sleep(80);

    const reply = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'rsi3');
    expect(reply).toBeDefined();
    expect(reply.event).toBe('rpc.error');
    expect(typeof reply.payload?.message).toBe('string');

    client.end();
  });

  it('claim_chat RPC claims the chat slot so deliver() reaches a TUI client', async () => {
    await startCliAdapter();

    const { getChannelAdapter } = await import('./channel-registry.js');

    const client = await connectClient();
    const lines = collectLines(client);

    // Claim the slot via RPC — no plain chat involved.
    client.write(JSON.stringify({ rpc: 'claim_chat', id: 'rc1' }) + '\n');
    await sleep(60);

    const ack = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'rc1');
    expect(ack).toBeDefined();
    expect(ack.event).toBe('rpc.result');
    expect(ack.payload).toEqual(expect.objectContaining({ ok: true }));

    // deliver() should now reach this client even though we never sent a plain
    // chat frame.
    const adapter = getChannelAdapter('cli');
    await adapter!.deliver('local', null, { kind: 'chat', content: { text: 'pong' } });
    await sleep(60);

    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed.some((p) => p.event === 'chat' && p.payload?.text === 'pong')).toBe(true);

    client.end();
  });

  it('claim_chat supersedes an existing chat client', async () => {
    await startCliAdapter();

    const a = await connectClient();
    const aLines = collectLines(a);
    a.write(JSON.stringify({ text: 'first' }) + '\n');
    await sleep(50);

    const b = await connectClient();
    b.write(JSON.stringify({ rpc: 'claim_chat', id: 'rc2' }) + '\n');
    await sleep(60);

    expect(aLines.some((l) => l.includes('superseded'))).toBe(true);

    a.end();
    b.end();
  });

  it('unknown RPC name returns rpc.error', async () => {
    await startCliAdapter();

    const client = await connectClient();
    const lines = collectLines(client);

    client.write(JSON.stringify({ rpc: 'doesNotExist', id: 'r3' }) + '\n');
    await sleep(80);

    const reply = lines.map((l) => JSON.parse(l)).find((p) => p.id === 'r3');
    expect(reply).toBeDefined();
    expect(reply.event).toBe('rpc.error');
    expect(typeof reply.payload?.message).toBe('string');

    client.end();
  });
});
