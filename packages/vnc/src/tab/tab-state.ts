import { z } from 'zod';
import { vncSessionIdSchema, vncTargetSchema } from '@boafodesk/contracts';

/**
 * Saved state of a VNC tab. It never holds a password. The session id is from
 * the run that created it and is kept only so the tab can move to another
 * window: after a restart it no longer exists and the tab offers to reconnect.
 */
export const vncTabStateSchema = z.object({
  target: vncTargetSchema.nullable().catch(null).default(null),
  scaleToFit: z.boolean().catch(true).default(true),
  sessionId: vncSessionIdSchema.optional().catch(undefined),
});
export type VncTabState = z.infer<typeof vncTabStateSchema>;

export function createVncTabState(init?: Partial<VncTabState>): VncTabState {
  return vncTabStateSchema.parse({ ...init });
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreVncTabState(saved: unknown): VncTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return vncTabStateSchema.parse(source);
}
