// nanoclaw TUI entrypoint. Phase 1.3 hands the stub backend to the
// ported openclaw runTui() so the chat layout actually renders. Real
// chat I/O lands in Phase 2 inside CliSocketChatClient.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CliSocketChatClient } from './cli-socket-chat.js';
import { runTui } from './tui.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sockPath = path.resolve(here, '../../data/cli.sock');

const backend = new CliSocketChatClient(sockPath);
const result = await runTui({ backend, historyLimit: 200 });
process.exit(result?.exitReason === 'exit' ? 0 : 0);
