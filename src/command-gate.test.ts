import { describe, expect, test } from 'vitest';

import { isSessionResetCommand } from './command-gate.js';

describe('isSessionResetCommand', () => {
  test.each([
    ['/clear', true],
    ['/newsession', true],
    ['/Clear', true],
    ['/clear  ', true],
    ['/clear with trailing args', true],
    ['/newsession something', true],
    ['  /clear', true],
  ])('plain text %j → %s', (input, expected) => {
    expect(isSessionResetCommand(input)).toBe(expected);
  });

  test.each([
    ['/model sonnet', false],
    ['/compact', false],
    ['/clearwhatever', false],
    ['hello', false],
    ['', false],
    ['/', false],
  ])('non-reset %j → false', (input) => {
    expect(isSessionResetCommand(input)).toBe(false);
  });

  test('chat-sdk JSON payload is unwrapped before matching', () => {
    expect(isSessionResetCommand(JSON.stringify({ text: '/clear', author: 'u' }))).toBe(true);
    expect(isSessionResetCommand(JSON.stringify({ text: '/newsession', author: 'u' }))).toBe(true);
    expect(isSessionResetCommand(JSON.stringify({ text: '/model haiku', author: 'u' }))).toBe(false);
    expect(isSessionResetCommand(JSON.stringify({ text: 'hi', author: 'u' }))).toBe(false);
  });
});
