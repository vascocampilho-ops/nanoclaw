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
});
