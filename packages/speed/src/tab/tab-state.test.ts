import { describe, expect, it } from 'vitest';
import {
  createDashboardTabState,
  dashboardTabStateSchema,
  restoreDashboardTabState,
} from './tab-state';

describe('dashboard tab state', () => {
  it('has defaults', () => {
    expect(createDashboardTabState()).toEqual({ range: '7d', networkId: null });
    expect(createDashboardTabState({ range: '1y' })).toEqual({ range: '1y', networkId: null });
  });

  it('restores saved state', () => {
    expect(restoreDashboardTabState({ range: '30d', networkId: 'abc' })).toEqual({
      range: '30d',
      networkId: 'abc',
    });
  });

  it('falls back field by field on invalid or old state', () => {
    expect(restoreDashboardTabState({ range: '5y', networkId: 5 })).toEqual({
      range: '7d',
      networkId: null,
    });
    expect(restoreDashboardTabState({ range: '24h', extra: true })).toEqual({
      range: '24h',
      networkId: null,
    });
  });

  it('never throws on non-objects', () => {
    for (const saved of [null, undefined, 'x', 7, []]) {
      expect(restoreDashboardTabState(saved)).toEqual({ range: '7d', networkId: null });
    }
  });

  it('validates its own output', () => {
    expect(dashboardTabStateSchema.safeParse(createDashboardTabState()).success).toBe(true);
  });
});
