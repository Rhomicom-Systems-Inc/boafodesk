import { z } from 'zod';
import { historyRangeSchema, networkIdSchema } from '@boafodesk/contracts';

/**
 * Saved state of a dashboard tab: which history range and network it shows.
 * Each field falls back to its default, so state saved by another version
 * never stops the tab from opening.
 */
export const dashboardTabStateSchema = z.object({
  range: historyRangeSchema.catch('7d'),
  networkId: networkIdSchema.nullable().catch(null),
});
export type DashboardTabState = z.infer<typeof dashboardTabStateSchema>;

export function createDashboardTabState(init?: Partial<DashboardTabState>): DashboardTabState {
  return dashboardTabStateSchema.parse({ ...init });
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreDashboardTabState(saved: unknown): DashboardTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return dashboardTabStateSchema.parse(source);
}
