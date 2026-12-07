import { describe, expect, it } from 'vitest';
import { createMarkdownState, restoreMarkdownState } from './state';

describe('createMarkdownState', () => {
  it('starts in live mode with a new buffer', () => {
    const state = createMarkdownState();
    expect(state).toMatchObject({
      path: null,
      mode: 'live',
      focusMode: false,
      typewriterMode: false,
    });
    expect(state.bufferId.length).toBeGreaterThan(0);
  });

  it('turns a location into the starting cursor', () => {
    expect(
      createMarkdownState({ path: '/a.md', location: { line: 3, column: 2 } }).selection,
    ).toEqual({
      line: 3,
      column: 2,
    });
  });
});

describe('restoreMarkdownState', () => {
  it('keeps current state as it is', () => {
    const state = createMarkdownState({ path: '/a.md', mode: 'source', focusMode: true });
    expect(restoreMarkdownState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it('migrates the first version of the state', () => {
    expect(restoreMarkdownState({ bufferId: 'b1' })).toMatchObject({
      bufferId: 'b1',
      path: null,
      encoding: 'utf-8',
      mode: 'live',
    });
    expect(
      restoreMarkdownState({ bufferId: 'b2', path: '/x.md', scrollTop: -1 }),
    ).not.toHaveProperty('scrollTop');
  });

  it('rejects state it cannot read', () => {
    expect(() => restoreMarkdownState({ path: '/x.md' })).toThrow();
    expect(() => restoreMarkdownState(null)).toThrow();
  });
});
