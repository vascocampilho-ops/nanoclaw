/**
 * Per-message model selection via hashtag.
 *
 * Users can append `#haiku`, `#sonnet`, or `#opus` to a message to ask the
 * agent to process that turn with a specific Claude model. The tag is
 * stripped from visible content before it reaches the agent and is stored
 * on the inbound row as `model_override`. The container's poll-loop reads
 * the column and passes the model through to the provider's query.
 *
 * Host-side only. Container-side complexity-based auto-escalation runs
 * independently and only kicks in when there's no explicit tag.
 */

/**
 * Hashtag → Claude model identifier map. Kept conservative: only the three
 * tiers we actually need. Extend here if/when the SDK names change.
 *
 * Model IDs match what the Claude Agent SDK accepts in `options.model`.
 */
const MODEL_TAG_MAP: Record<string, string> = {
  haiku: 'claude-haiku-4-5',
  sonnet: 'claude-sonnet-4-6',
  opus: 'claude-opus-4-7',
};

const MODEL_TAG_RE = /#(haiku|sonnet|opus)\b/gi;

export interface ModelOverrideExtraction {
  /** Resolved model id, or null if no tag was found. */
  model: string | null;
  /** The tag name that matched (for logging). */
  tagName: string | null;
  /** Input text with the tag stripped (trimmed). Unchanged if no match. */
  text: string;
}

/**
 * Strip a model hashtag from a single message's text and return the
 * resolved model id. If multiple tags are present, the first match wins;
 * all tags are stripped from the returned text.
 */
export function extractModelOverride(text: string): ModelOverrideExtraction {
  const match = text.match(/#(haiku|sonnet|opus)\b/i);
  if (!match) {
    return { model: null, tagName: null, text };
  }
  const tagName = match[1].toLowerCase();
  const model = MODEL_TAG_MAP[tagName] ?? null;
  const stripped = text.replace(MODEL_TAG_RE, '').replace(/\s+/g, ' ').trim();
  return { model, tagName, text: stripped };
}

/**
 * Key under which the sticky `/model` preference is stored in session_preferences.
 * Must match `container/agent-runner/src/db/session-prefs.ts:MODEL_PREF_KEY` —
 * host writes, container reads, no shared module across the Node/Bun boundary.
 */
export const MODEL_PREF_KEY = 'model';

const CLEAR_ALIASES = new Set(['default', 'reset', 'clear']);

export type ModelArgResolution =
  | { kind: 'set'; model: string }
  | { kind: 'clear' }
  | { kind: 'invalid'; input: string };

/**
 * Map the user-supplied argument to `/model` to either a model id, a clear
 * request (revert to provider default), or an invalid result. Accepts the
 * same short names as the `#hashtag` route plus aliases for clearing.
 */
export function resolveModelArg(rawArg: string): ModelArgResolution {
  const arg = rawArg.trim().toLowerCase();
  if (arg === '') return { kind: 'invalid', input: '' };
  if (CLEAR_ALIASES.has(arg)) return { kind: 'clear' };
  const model = MODEL_TAG_MAP[arg];
  if (model) return { kind: 'set', model };
  return { kind: 'invalid', input: arg };
}

/** Short names accepted by `/model` (used for help text on invalid input). */
export function listModelShortNames(): string[] {
  return Object.keys(MODEL_TAG_MAP);
}
