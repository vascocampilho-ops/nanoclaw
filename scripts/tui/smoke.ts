// Phase 2 smoke probe — connect CliSocketChatClient to the live cli.sock,
// exercise the read-only RPCs, and verify shapes. Does NOT call sendChat
// (we don't want to ping the wired agent during a smoke).
//
// Run: pnpm exec tsx scripts/tui/smoke.ts
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CliSocketChatClient } from './cli-socket-chat.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sockPath = path.resolve(here, '../../data/cli.sock');

const client = new CliSocketChatClient(sockPath);

await new Promise<void>((resolve, reject) => {
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    reject(new Error('connect timeout'));
  }, 2000);
  client.onConnected = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve();
  };
  client.onDisconnected = (reason) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(new Error(`disconnected before connect: ${reason}`));
  };
  client.start();
});

console.log(`[smoke] connected to ${sockPath}`);

const agents = await client.listAgents();
console.log(`[smoke] listAgents: ${agents.agents.length} agent(s), default=${agents.defaultId}`);
for (const a of agents.agents) {
  console.log(`[smoke]   - ${a.id}  ${a.name ?? '(no name)'}`);
}

if (agents.defaultId) {
  const sessions = await client.listSessions({ agentGroupId: agents.defaultId });
  console.log(`[smoke] listSessions(${agents.defaultId}): ${sessions.count} session(s)`);
  for (const s of sessions.sessions.slice(0, 5)) {
    console.log(`[smoke]   - ${s.key}  updated=${s.updatedAt ?? '(null)'}`);
  }
}

client.stop();
console.log('[smoke] ok');
process.exit(0);
