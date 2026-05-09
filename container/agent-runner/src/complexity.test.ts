import { describe, it, expect } from 'bun:test';

import { scoreComplexity } from './complexity.js';

function msg(content: string, kind = 'chat'): { content: string; kind: string } {
  return { content, kind };
}

describe('scoreComplexity', () => {
  it('returns 0 for an empty batch', () => {
    expect(scoreComplexity([])).toBe(0);
  });

  it('returns 0 when no chatty messages are present', () => {
    expect(scoreComplexity([msg('heartbeat', 'system')])).toBe(0);
  });

  it('scores casual short messages near zero', () => {
    expect(scoreComplexity([msg('hey')])).toBeLessThan(2);
  });

  it('scores decision language (2 each)', () => {
    const score = scoreComplexity([msg('should I go with Option A or Option B? Which is best?')]);
    // 'should i' + 'which' + 'what\'s best' = 3 matches * 2 = 6, plus a multi-question bonus
    expect(score).toBeGreaterThanOrEqual(5);
  });

  it('scores strategy/design patterns', () => {
    expect(
      scoreComplexity([msg('help me refactor this architecture and design a new framework')]),
    ).toBeGreaterThanOrEqual(5);
  });

  it('adds length weight for long messages', () => {
    const long = 'a '.repeat(600); // ~1200 chars, all letters
    expect(scoreComplexity([msg(long)])).toBeGreaterThanOrEqual(2);
  });

  it('counts multiple ? as multi-part', () => {
    // Avoid matching other patterns
    const score = scoreComplexity([msg('okay? fine? cool?')]);
    expect(score).toBeGreaterThanOrEqual(2);
  });

  it('adds a batch bonus for 3+ messages', () => {
    const score = scoreComplexity([msg('aaa'), msg('bbb'), msg('ccc')]);
    expect(score).toBeGreaterThanOrEqual(1);
  });

  it('case-insensitive matching', () => {
    expect(scoreComplexity([msg('SHOULD I refactor the ARCHITECTURE?')])).toBeGreaterThanOrEqual(4);
  });
});
