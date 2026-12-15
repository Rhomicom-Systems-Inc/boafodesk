import { z } from 'zod';
import { connectionIdSchema, linkFromInit, sshTargetSchema } from '@boafodesk/contracts';
import { parseQuickConnect } from './quick-connect';

/** Saved state of an SSH tab. The connection id is from the run that created it. */
export const sshTabStateSchema = z.object({
  target: sshTargetSchema,
  /** The title main gave the connection, shown while the tab is a placeholder. */
  title: z.string().max(255).default(''),
  connectionId: connectionIdSchema.optional(),
  /**
   * A remote folder to change into once the shell is ready, set by Duplicate.
   * Cleared after it is sent.
   */
  startFolder: z.string().min(1).max(4096).optional(),
  /** True for a duplicate tab: the profile's forwards stay with the original. */
  skipForwards: z.boolean().optional(),
  /**
   * True for a tab opened from an address that matched no saved session. The
   * tab shows the target and connects only when the user confirms. Cleared
   * once confirmed, and kept across restarts until then.
   */
  confirm: z.boolean().optional(),
});
export type SshTabState = z.infer<typeof sshTabStateSchema>;

/** State for a profile editor tab. Without a profile id the editor starts a new profile. */
export const profileTabStateSchema = z.object({
  profileId: z.string().min(1).max(128).optional(),
});
export type ProfileTabState = z.infer<typeof profileTabStateSchema>;

/**
 * Reads saved SSH tab state. Throws when the target is missing or invalid, so
 * the tab shows an error placeholder instead of connecting somewhere else.
 * An old state that only had a text target ("user@host:port") is accepted.
 */
export function restoreSshTabState(saved: unknown): SshTabState {
  if (typeof saved === 'object' && saved !== null) {
    const record = saved as Record<string, unknown>;
    if (typeof record['target'] === 'string') {
      const parsed = parseQuickConnect(record['target']);
      if (parsed) return sshTabStateSchema.parse({ ...record, target: parsed });
    }
  }
  return sshTabStateSchema.parse(saved);
}

/**
 * State for a new SSH tab. A target is required, or an address resolved by
 * main (`{ link }`): a matching saved session connects at once, any other
 * address waits for the user to confirm.
 */
export function createSshTabState(init?: unknown): SshTabState {
  const link = linkFromInit(init);
  if (link) {
    const { address, session } = link;
    if (session) return sshTabStateSchema.parse({ target: { profileId: session.id } });
    return sshTabStateSchema.parse({
      target: {
        host: address.host,
        port: address.port,
        ...(address.user ? { username: address.user } : {}),
      },
      confirm: true,
    });
  }
  const parsed = sshTabStateSchema.partial().safeParse(init ?? {});
  if (!parsed.success || !parsed.data.target) throw new Error('An SSH tab needs a target');
  return sshTabStateSchema.parse(parsed.data);
}
