// nanoclaw TUI entrypoint. Phase 1 boots the backend stub; Phase 1.3 will
// hand the backend off to runTui() so the chat layout actually renders.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CliSocketChatClient } from './cli-socket-chat.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sockPath = path.resolve(here, '../../data/cli.sock');

const backend = new CliSocketChatClient(sockPath);
backend.start();
console.log(`[tui-stub] backend started against ${sockPath}`);
console.log('[tui-stub] full TUI wires up in Phase 1.3');
