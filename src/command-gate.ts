/**
 * Host-side command gate. Classifies inbound slash commands and gates
 * them before they reach the container.
 *
 * - Filtered commands: dropped silently (never reach the container)
 * - Admin commands: checked against user_roles; denied senders get a
 *   "Permission denied" response written directly to messages_out
 * - Normal messages: pass through unchanged
 */
import { getDb, hasTable } from './db/connection.js';

export type GateResult =
  | { action: 'pass' }
  | { action: 'filter' }
  | { action: 'deny'; command: string }
  | { action: 'immediate'; command: string; args?: string };

const FILTERED_COMMANDS = new Set(['/help', '/login', '/logout', '/doctor', '/config', '/remote-control']);
const ADMIN_COMMANDS = new Set(['/clear', '/compact', '/context', '/cost', '/files']);
// Handled immediately by the host — never queued for the agent.
const IMMEDIATE_COMMANDS = new Set(['/ping', '/status', '/cancel']);
// Admin-only immediate commands. Carry an `args` payload (rest of the line)
// so the router dispatcher can act on it.
const IMMEDIATE_ADMIN_COMMANDS = new Set(['/model']);
// Commands that semantically reset the session — sticky session preferences
// (e.g. `/model` choice) shouldn't survive across them. `/clear` wipes SDK
// context; `/newsession` is a passthrough but the user's mental model is
// "fresh start". Both should drop the sticky model.
const SESSION_RESET_COMMANDS = new Set(['/clear', '/newsession']);

/**
 * Classify a message and decide whether it should reach the container.
 * Returns 'pass' for normal messages and authorized admin commands,
 * 'filter' for silently-dropped commands, 'deny' for unauthorized
 * admin commands.
 */
export function gateCommand(content: string, userId: string | null, agentGroupId: string): GateResult {
  let text: string;
  try {
    const parsed = JSON.parse(content);
    text = (parsed.text || '').trim();
  } catch {
    text = content.trim();
  }

  if (!text.startsWith('/')) return { action: 'pass' };

  const firstSpace = text.search(/\s/);
  const command = (firstSpace === -1 ? text : text.slice(0, firstSpace)).toLowerCase();
  const args = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();

  if (FILTERED_COMMANDS.has(command)) return { action: 'filter' };

  if (IMMEDIATE_COMMANDS.has(command)) return { action: 'immediate', command };

  if (IMMEDIATE_ADMIN_COMMANDS.has(command)) {
    if (isAdmin(userId, agentGroupId)) {
      return { action: 'immediate', command, args };
    }
    return { action: 'deny', command };
  }

  if (ADMIN_COMMANDS.has(command)) {
    if (isAdmin(userId, agentGroupId)) {
      return { action: 'pass' };
    }
    return { action: 'deny', command };
  }

  // Unknown slash commands pass through (the agent/SDK handles them)
  return { action: 'pass' };
}

/**
 * True if the message starts with a slash command that semantically resets
 * the session — see `SESSION_RESET_COMMANDS`. The router uses this to clear
 * sticky session preferences before the command flows through to the
 * container, so the next batch starts with no carry-over.
 */
export function isSessionResetCommand(content: string): boolean {
  let text: string;
  try {
    const parsed = JSON.parse(content);
    text = (parsed.text || '').trim();
  } catch {
    text = content.trim();
  }
  if (!text.startsWith('/')) return false;
  const firstSpace = text.search(/\s/);
  const command = (firstSpace === -1 ? text : text.slice(0, firstSpace)).toLowerCase();
  return SESSION_RESET_COMMANDS.has(command);
}

function isAdmin(userId: string | null, agentGroupId: string): boolean {
  if (!userId) return false;
  if (!hasTable(getDb(), 'user_roles')) return true; // no permissions module = allow all
  const db = getDb();
  const row = db
    .prepare(
      `SELECT 1 FROM user_roles
       WHERE user_id = ?
         AND (role = 'owner' OR role = 'admin')
         AND (agent_group_id IS NULL OR agent_group_id = ?)
       LIMIT 1`,
    )
    .get(userId, agentGroupId);
  return row != null;
}
