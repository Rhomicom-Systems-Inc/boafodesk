import { z } from 'zod';
import { linkFromInit, vncSessionIdSchema, vncTargetSchema } from '@boafodesk/contracts';

/**
 * Saved state of a VNC tab. It never holds a password. The session id is from
 * the run that created it and is kept only so the tab can move to another
 * window: after a restart it no longer exists and the tab offers to reconnect.
 */
export const vncTabStateSchema = z.object({
  target: vncTargetSchema.nullable().catch(null).default(null),
  scaleToFit: z.boolean().catch(true).default(true),
  sessionId: vncSessionIdSchema.optional().catch(undefined),
  /**
   * Set only on a new tab for an address that matched a saved VNC connection:
   * the tab connects at once. Never kept: the tab drops it when it starts.
   */
  connect: z.literal(true).optional().catch(undefined),
});
export type VncTabState = z.infer<typeof vncTabStateSchema>;

/**
 * State for a new VNC tab. `{ link }` is an address resolved by main: a
 * matching saved VNC connection connects at once; any other address fills
 * the form, through the host's saved SSH session when main found one.
 */
export function createVncTabState(init?: unknown): VncTabState {
  const link = linkFromInit(init);
  if (link?.address.kind === 'vnc') {
    const { address, session, tunnel } = link;
    if (session)
      return vncTabStateSchema.parse({ target: { profileId: session.id }, connect: true });
    return vncTabStateSchema.parse({
      target: {
        host: address.host,
        port: address.port,
        route: tunnel ? { kind: 'ssh', sshProfileId: tunnel.id } : { kind: 'direct' },
      },
    });
  }
  const source = typeof init === 'object' && init !== null && !Array.isArray(init) ? init : {};
  return vncTabStateSchema.parse({ ...source, connect: undefined });
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreVncTabState(saved: unknown): VncTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return vncTabStateSchema.parse({ ...source, connect: undefined });
}
