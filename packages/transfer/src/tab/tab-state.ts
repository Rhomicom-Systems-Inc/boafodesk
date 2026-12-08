import { z } from 'zod';
import { connectionIdSchema, ftpTargetSchema, sshTargetSchema } from '@boafodesk/contracts';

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
});
export type TransferTabState = z.infer<typeof transferTabStateSchema>;

export function createTransferTabState(init?: Partial<TransferTabState>): TransferTabState {
  return transferTabStateSchema.parse(init ?? {});
}

/** Throws on state this version cannot use, so the tab shows an error placeholder. */
export function restoreTransferTabState(saved: unknown): TransferTabState {
  return transferTabStateSchema.parse(saved ?? {});
}
