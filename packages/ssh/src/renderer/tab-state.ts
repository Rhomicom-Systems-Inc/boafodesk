import { z } from 'zod';
import { connectionIdSchema, sshTargetSchema } from '@boafodesk/contracts';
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

/** State for a new SSH tab. A target is required. */
export function createSshTabState(init?: Partial<SshTabState>): SshTabState {
  if (!init?.target) throw new Error('An SSH tab needs a target');
  return sshTabStateSchema.parse(init);
}
