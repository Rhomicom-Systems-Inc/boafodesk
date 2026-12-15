import { z } from 'zod';
import { viewerInitSchema } from '@boafodesk/contracts';

/** Most open nodes a tab saves. The shallowest are kept. */
export const MAX_SAVED_EXPANDED = 500;

/**
 * A tree tab: the file, the nodes that are open, the selected node and how far
 * the list is scrolled. Nodes are saved as paths (`/root/item[3]` or
 * `$.items[2]`), not ids, so the state still fits after the file is saved again.
 */
export const treeStateSchema = viewerInitSchema.extend({
  expanded: z.array(z.string().min(1).max(2048)).max(MAX_SAVED_EXPANDED).default([]),
  selected: z.string().min(1).max(2048).nullable().default(null),
  scrollTop: z.number().min(0).default(0),
});
export type TreeState = z.infer<typeof treeStateSchema>;

export function createTreeState(init: Partial<TreeState> = {}): TreeState {
  return treeStateSchema.parse(init);
}

export function restoreTreeState(saved: unknown): TreeState {
  return treeStateSchema.parse(saved);
}
