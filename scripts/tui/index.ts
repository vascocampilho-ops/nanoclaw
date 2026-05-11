// nanoclaw TUI entrypoint.
//
// `nclaw [<agent>]` resolves the target agent group, ensures a per-agent
// `cli/local-<folder>` messaging group + wiring exists, then hands a
// CliSocketChatClient configured for that target to the ported openclaw
// runTui. Without an argument, defaults to the global owner's primary
// DM-wired agent (see scripts/tui/agent-resolve.ts).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initDb } from '../../src/db/connection.js';
import { runMigrations } from '../../src/db/migrations/index.js';
import { ensureCliWiringForAgent } from './auto-wire.js';
import { resolveAgent, resolveOwnerSenderId } from './agent-resolve.js';
import { CliSocketChatClient } from './cli-socket-chat.js';
import { readLastSessionForAgentGroup } from './tui-last-session.js';
import { runTui } from './tui.js';
import { getAllAgentGroups } from '../../src/db/agent-groups.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const sockPath = path.join(repoRoot, 'data', 'cli.sock');
const dbPath = path.join(repoRoot, 'data', 'v2.db');

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(`nclaw — NanoClaw TUI\n\nUsage:\n  nclaw [<agent>]      Open a chat window targeting <agent> (name or folder; fuzzy)\n  nclaw                 Default to the owner's DM-wired agent\n  nclaw --list-agents   List known agents and exit\n  nclaw --help, -h      Show this message\n`);
  process.exit(0);
}

const db = initDb(dbPath);
runMigrations(db);

if (argv.includes('--list-agents')) {
  const agents = getAllAgentGroups();
  for (const a of agents) {
    process.stdout.write(`${a.id}\t${a.name}\t${a.folder}\n`);
  }
  process.exit(0);
}

const query = argv.find((a) => !a.startsWith('-'));
const agent = resolveAgent(query);
const mg = ensureCliWiringForAgent(agent);
const senderId = resolveOwnerSenderId();

const backend = new CliSocketChatClient(sockPath, {
  target: { channelType: 'cli', platformId: mg.platform_id, threadId: null },
  senderId,
  defaultAgentId: agent.id,
});

// Best-effort resume: if ~/.nanoclaw/state/tui/last-session.json holds a
// session for this agent group, hand it to runTui so the TUI header and
// session label match what we last wrote on sendChat. A missing/corrupt
// file → null, and the TUI starts blank (its default for this agent).
const remembered = await readLastSessionForAgentGroup({ agentGroupId: agent.id });
const sessionHint = remembered?.sessionKey;

const result = await runTui({ backend, historyLimit: 200, session: sessionHint });
process.exit(result?.exitReason === 'exit' ? 0 : 0);
