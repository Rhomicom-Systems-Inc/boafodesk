import { z } from 'zod';
import { scanForTokens } from '../shared/token-scan';

const sourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), path: z.string().min(1).max(4096) }),
  z.object({ kind: z.literal('url'), url: z.string().min(1).max(8192) }),
]);
export type SpecSource = z.infer<typeof sourceSchema>;

/**
 * Saved state of a spec tab: where the spec came from, so the tab can offer
 * to load it again. Never the spec itself, and never the origins the user
 * allowed for remote references (those last for the session). `start` is
 * what a command asks the tab to do when it opens, and is not saved.
 */
export const specTabStateSchema = z.object({
  source: sourceSchema.nullable().catch(null).default(null),
  start: z.enum(['file', 'url']).nullable().catch(null).default(null),
});
export type SpecTabState = z.infer<typeof specTabStateSchema>;

export function createSpecTabState(init?: Partial<SpecTabState>): SpecTabState {
  return specTabStateSchema.parse({ ...init });
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreSpecTabState(saved: unknown): SpecTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return { ...specTabStateSchema.parse(source), start: null };
}

/** The source for the session file. A URL that holds a token-like value is dropped. */
export function sourceForSession(source: SpecSource | null): SpecSource | null {
  if (source === null) return null;
  if (source.kind === 'url' && scanForTokens(source.url).length > 0) return null;
  return source;
}
