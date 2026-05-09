/**
 * Batch complexity scorer for auto-escalation.
 *
 * Runs per-batch inside the poll-loop when `autoEscalate` is configured.
 * Looks at the combined inbound text and returns a numeric score; the
 * poll-loop compares to the configured threshold (default 5) to decide
 * whether to bump the Claude model from the per-agent default to the
 * escalation target (typically Haiku → Sonnet).
 *
 * The heuristic is lifted from the v1 routing layer and refined so it
 * doesn't trigger on casual one-liners. It is not a classifier: a score
 * of 5+ just means "this batch has several signals of being substantive."
 * False positives cost a bit of money; false negatives just mean a quick
 * Haiku reply — neither is catastrophic.
 */

export interface ScoreableMessage {
  content: string;
  kind: string;
}

/**
 * Patterns lifted from the v1 heuristic. `g` flag so we can count matches.
 * Keep these tight — loose matches mean every friendly chat escalates.
 */
const DECISION_RE = /\b(should\s+i|which|compare|choose|evaluate|trade.off|what's\s+best|pros\s+and\s+cons|decision|recommend)\b/gi;
const STRATEGY_RE = /\b(vault|strategy|architecture|refactor|design|framework|pattern|approach|philosophy|reflect|update.*decision)\b/gi;
const DATA_RE = /\b(analyze|interpret|summarize|extract|data|financial|pdf|document|transcript|report|findings)\b/gi;
const IMPORTANCE_RE = /\b(critical|urgent|important|strategic|major|fundamental|essential)\b/gi;

/**
 * Score a batch of inbound messages. Higher = more likely to benefit
 * from a stronger model. Chat-like messages only — other kinds (system,
 * schedule, ack) are ignored since they're not user reasoning inputs.
 */
export function scoreComplexity(messages: ScoreableMessage[]): number {
  const chatty = messages.filter((m) => m.kind === 'chat' || m.kind === 'chat-sdk');
  if (chatty.length === 0) return 0;

  const combined = chatty.map((m) => m.content).join(' ').toLowerCase();
  let score = 0;

  score += (combined.match(DECISION_RE) || []).length * 2;
  score += (combined.match(STRATEGY_RE) || []).length * 2;
  score += (combined.match(DATA_RE) || []).length * 1.5;
  score += (combined.match(IMPORTANCE_RE) || []).length * 1;

  // Length weight: very long messages are usually worth a stronger model.
  score += combined.length > 1000 ? 2 : combined.length > 500 ? 1 : 0;

  // Multi-part questions suggest compound reasoning.
  const questionCount = (combined.match(/\?/g) || []).length;
  score += Math.max(0, (questionCount - 1) * 1);

  // Multi-message batch — the user is piling on context.
  if (chatty.length > 2) score += 1;

  return score;
}
