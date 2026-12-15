import { z } from 'zod';
import {
  connectionIdSchema,
  ftpsSecurity,
  ftpTargetSchema,
  linkFromInit,
  sshTargetSchema,
  type ResolvedLink,
} from '@boafodesk/contracts';

/** What a transfer tab connects to. SFTP goes over SSH, FTP and FTPS over the FTP engine. */
export const transferTargetSchema = z.discriminatedUnion('protocol', [
  z.object({ protocol: z.literal('sftp'), target: sshTargetSchema }),
  z.object({ protocol: z.literal('ftp'), target: ftpTargetSchema }),
]);
export type TransferTarget = z.infer<typeof transferTargetSchema>;

/**
 * Saved state of a transfer tab. Without a target the tab shows its start
 * screen. The connection id is from the run that created it: after a restart
 * or a crash it no longer exists and the tab offers to reconnect.
 */
export const transferTabStateSchema = z.object({
  target: transferTargetSchema.nullable().default(null),
  connectionId: connectionIdSchema.optional(),
  localDir: z.string().min(1).max(4096).optional(),
  remoteDir: z.string().min(1).max(4096).optional(),
  /**
   * True for a tab opened from an address that matched no saved session: it
   * shows the target and connects only when the user confirms.
   */
  confirm: z.boolean().optional(),
});
export type TransferTabState = z.infer<typeof transferTabStateSchema>;

/** The target for an address main resolved: its saved session, or the host itself. */
function targetOfLink(link: ResolvedLink): TransferTarget | null {
  const { address, session } = link;
  const user = address.user ? { username: address.user } : {};
  if (address.kind === 'sftp') {
    return {
      protocol: 'sftp',
      target: session
        ? { profileId: session.id }
        : { host: address.host, port: address.port, ...user },
    };
  }
  if (address.kind === 'ftp' || address.kind === 'ftps') {
    return {
      protocol: 'ftp',
      target: session
        ? { siteId: session.id }
        : { host: address.host, port: address.port, ...user, security: ftpsSecurity(address) },
    };
  }
  return null;
}

/**
 * State for a new transfer tab. `{ link }` is an address resolved by main:
 * a matching saved session connects at once, any other address waits for the
 * user to confirm.
 */
export function createTransferTabState(init?: unknown): TransferTabState {
  const link = linkFromInit(init);
  const target = link ? targetOfLink(link) : null;
  if (link && target) {
    return transferTabStateSchema.parse({
      target,
      ...(link.address.path ? { remoteDir: link.address.path } : {}),
      ...(link.session ? {} : { confirm: true }),
    });
  }
  return transferTabStateSchema.parse(init ?? {});
}

/** Throws on state this version cannot use, so the tab shows an error placeholder. */
export function restoreTransferTabState(saved: unknown): TransferTabState {
  return transferTabStateSchema.parse(saved ?? {});
}
