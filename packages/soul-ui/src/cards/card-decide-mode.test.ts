import { describe, expect, it } from 'vitest';
import { cardDecideMode } from './card-decide-mode';

describe('cardDecideMode', () => {
  it.each([
    [{ status: 'review', blockedKind: null }, undefined, 'decide'],
    [{ status: 'blocked', blockedKind: 'question' }, undefined, 'decide'],
    [{ status: 'running', blockedKind: null }, [{ status: 'running' }], 'working'],
    [{ status: 'running', blockedKind: null }, [], 'resume'],
    [{ status: 'awaiting_verification', blockedKind: null }, undefined, 'working'],
    [{ status: 'blocked', blockedKind: 'limit' }, undefined, 'working'],
    [{ status: 'todo', blockedKind: null }, undefined, 'idle'],
  ] as const)('maps %o and %o to %s', (card, sessions, expected) => {
    expect(cardDecideMode(card, sessions)).toBe(expected);
  });
});
