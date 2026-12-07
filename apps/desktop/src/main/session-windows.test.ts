import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ dialog: {}, screen: {} }));

import { allowCrashReload, MAX_CRASH_RELOADS } from './session-windows';

describe('allowCrashReload', () => {
  it('allows three reloads a minute, then refuses', () => {
    const history: number[] = [];
    for (let i = 0; i < MAX_CRASH_RELOADS; i += 1) {
      expect(allowCrashReload(history, 1000 + i)).toBe(true);
    }
    expect(allowCrashReload(history, 2000)).toBe(false);
    expect(history).toHaveLength(MAX_CRASH_RELOADS);
  });

  it('forgets crashes older than a minute', () => {
    const history = [0, 10, 20];
    expect(allowCrashReload(history, 60_015)).toBe(true);
    expect(history).toEqual([20, 60_015]);
  });
});
