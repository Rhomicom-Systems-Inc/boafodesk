import { describe, expect, it } from 'vitest';
import { followManualCheck } from './UpdateNotice';

describe('followManualCheck', () => {
  it('ignores background results when no check was asked for', () => {
    expect(followManualCheck(null, { state: 'none' })).toBeNull();
    const shown = { state: 'none' } as const;
    expect(followManualCheck(shown, { state: 'error', message: 'offline' })).toBe(shown);
  });

  it('ends a manual check at its result', () => {
    const checking = { state: 'checking' } as const;
    expect(followManualCheck(checking, { state: 'checking' })).toBe(checking);
    expect(followManualCheck(checking, { state: 'none' })).toEqual({ state: 'none' });
    expect(followManualCheck(checking, { state: 'error', message: 'offline' })).toEqual({
      state: 'error',
      message: 'offline',
    });
    expect(followManualCheck(checking, { state: 'available', version: '0.0.2' })).toBeNull();
  });
});
