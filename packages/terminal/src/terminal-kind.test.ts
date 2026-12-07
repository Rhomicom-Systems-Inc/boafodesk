// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { terminalKind } from './terminal-kind';

describe('terminalKind state', () => {
  it('gives every new tab a restoreId', () => {
    const a = terminalKind.create();
    const b = terminalKind.create({ shellId: 'zsh', cwd: '/tmp' });
    expect(a.restoreId).toBeTruthy();
    expect(b.restoreId).toBeTruthy();
    expect(a.restoreId).not.toBe(b.restoreId);
    expect(b).toMatchObject({ shellId: 'zsh', cwd: '/tmp' });
  });

  it('adds a restoreId to state saved by an older version and keeps an existing one', () => {
    const old = terminalKind.restore({ sessionId: 's1', cwd: '/home' });
    expect(old.restoreId).toBeTruthy();
    expect(old).toMatchObject({ sessionId: 's1', cwd: '/home' });
    expect(terminalKind.restore({ restoreId: 'keep-me' }).restoreId).toBe('keep-me');
  });

  it('rejects state of the wrong shape', () => {
    expect(() => terminalKind.restore({ cwd: 5 })).toThrow();
  });
});
