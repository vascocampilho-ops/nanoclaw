import { describe, it, expect } from 'vitest';

import { extractModelOverride, resolveModelArg, MODEL_PREF_KEY } from './model-routing.js';

describe('extractModelOverride', () => {
  it('returns no override when no tag is present', () => {
    const r = extractModelOverride('hello world');
    expect(r.model).toBeNull();
    expect(r.tagName).toBeNull();
    expect(r.text).toBe('hello world');
  });

  it('extracts #haiku and strips it', () => {
    const r = extractModelOverride('do this quick thing #haiku');
    expect(r.model).toBe('claude-haiku-4-5');
    expect(r.tagName).toBe('haiku');
    expect(r.text).toBe('do this quick thing');
  });

  it('extracts #opus anywhere in the message', () => {
    const r = extractModelOverride('#opus please help me design this');
    expect(r.model).toBe('claude-opus-4-7');
    expect(r.text).toBe('please help me design this');
  });

  it('extracts #sonnet case-insensitively', () => {
    const r = extractModelOverride('analyze this #SONNET carefully');
    expect(r.model).toBe('claude-sonnet-4-6');
    expect(r.tagName).toBe('sonnet');
    expect(r.text).toBe('analyze this carefully');
  });

  it('strips multiple occurrences of the tag', () => {
    const r = extractModelOverride('#opus do X #opus and Y');
    expect(r.model).toBe('claude-opus-4-7');
    expect(r.text).toBe('do X and Y');
  });

  it('ignores hashtags that are not a model name', () => {
    const r = extractModelOverride('look at #project Alpha');
    expect(r.model).toBeNull();
    expect(r.text).toBe('look at #project Alpha');
  });

  it('does not match tags mid-word', () => {
    const r = extractModelOverride('nothaiku stuff');
    expect(r.model).toBeNull();
    expect(r.text).toBe('nothaiku stuff');
  });
});

describe('resolveModelArg', () => {
  it('resolves a known short name to a Claude model id', () => {
    expect(resolveModelArg('sonnet')).toEqual({ kind: 'set', model: 'claude-sonnet-4-6' });
    expect(resolveModelArg('haiku')).toEqual({ kind: 'set', model: 'claude-haiku-4-5' });
    expect(resolveModelArg('opus')).toEqual({ kind: 'set', model: 'claude-opus-4-7' });
  });

  it('is case-insensitive and trims whitespace', () => {
    expect(resolveModelArg('  Sonnet  ')).toEqual({ kind: 'set', model: 'claude-sonnet-4-6' });
  });

  it('treats "default" / "reset" / "clear" as a clear request', () => {
    expect(resolveModelArg('default')).toEqual({ kind: 'clear' });
    expect(resolveModelArg('reset')).toEqual({ kind: 'clear' });
    expect(resolveModelArg('clear')).toEqual({ kind: 'clear' });
  });

  it('returns invalid for unknown names', () => {
    expect(resolveModelArg('gpt5')).toEqual({ kind: 'invalid', input: 'gpt5' });
  });

  it('returns invalid for empty args (asks user to specify)', () => {
    expect(resolveModelArg('')).toEqual({ kind: 'invalid', input: '' });
    expect(resolveModelArg('   ')).toEqual({ kind: 'invalid', input: '' });
  });

  it('exposes the preference key as a constant', () => {
    expect(MODEL_PREF_KEY).toBe('model');
  });
});
