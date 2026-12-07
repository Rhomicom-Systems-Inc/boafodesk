import { z } from 'zod';
import {
  connectionIdSchema,
  ftpSecuritySchema,
  queueActionSchema,
  remoteEntrySchema,
  transferDirectionSchema,
  transferJobSchema,
} from '@kentedesk/contracts';

/**
 * Messages between the transfer module in main and the transfer engine in the
 * remote-host process. They travel through packages/ssh unchanged
 * (RemoteHostAccess.postTransfer and onTransferEvent), so each side validates
 * what it receives with these schemas. The FTP password travels only inside
 * `ftpConnect` and is never written to logs or error messages.
 */

const id = z.string().min(1).max(128);
const remotePath = z.string().min(1).max(4096);
const localPath = z.string().min(1).max(4096);

export const ftpPlanSchema = z.object({
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  security: ftpSecuritySchema,
  /** "anonymous" when the site has no user name. */
  username: z.string().min(1).max(255),
  password: z.string().max(4096),
  /** Shown in the queue, e.g. "alice@example.com:21 (FTPS)". */
  server: z.string(),
  /** Parallel transfer connections to this server. Browsing uses one more. */
  maxConnections: z.number().int().min(1).max(10),
});
export type FtpPlan = z.infer<typeof ftpPlanSchema>;

export const fsCallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('realpath'), path: remotePath }),
  /** Value: { path, entries }. */
  z.object({ op: z.literal('list'), path: remotePath }),
  /** Value: RemoteEntry or null. */
  z.object({ op: z.literal('stat'), path: remotePath }),
  z.object({ op: z.literal('mkdir'), path: remotePath }),
  z.object({ op: z.literal('rename'), from: remotePath, to: remotePath }),
  /** Files, or folders with everything in them. */
  z.object({ op: z.literal('delete'), paths: z.array(remotePath).min(1).max(1000) }),
  /** Downloads one file, outside the queue, for remote editing. Value: the remote entry as read. */
  z.object({ op: z.literal('fetch'), remotePath, localPath }),
  /** Uploads one file, outside the queue, for remote editing. Value: the remote entry after writing. */
  z.object({ op: z.literal('put'), localPath, remotePath }),
]);
export type FsCall = z.infer<typeof fsCallSchema>;

export const engineRequestSchema = z.discriminatedUnion('type', [
  /** Engine-wide limits from settings. Sent at start and whenever a setting changes. */
  z.object({
    type: z.literal('configure'),
    /** Parallel transfers per server when the connection has no limit of its own (SFTP). */
    maxConnectionsPerServer: z.number().int().min(1).max(10),
    /** Automatic retries of a failed job, each resuming where it stopped. */
    retries: z.number().int().min(0).max(10),
  }),
  z.object({
    type: z.literal('ftpConnect'),
    connectionId: connectionIdSchema,
    plan: ftpPlanSchema,
  }),
  /** Answers a `certificate` event. */
  z.object({ type: z.literal('certificateReply'), requestId: id, accept: z.boolean() }),
  /** Ends an FTP connection and cancels its jobs. SSH connections end through packages/ssh. */
  z.object({ type: z.literal('ftpDisconnect'), connectionId: connectionIdSchema }),
  /** A file operation on an SSH (SFTP) or FTP connection, answered by a `result` event. */
  z.object({
    type: z.literal('call'),
    requestId: id,
    connectionId: connectionIdSchema,
    call: fsCallSchema,
  }),
  z.object({
    type: z.literal('queueAdd'),
    batchId: id,
    connectionId: connectionIdSchema,
    /** Server label for SSH connections. FTP connections use the plan's. */
    server: z.string(),
    direction: transferDirectionSchema,
    sources: z.array(z.string().min(1).max(4096)).min(1).max(1000),
    targetDir: z.string().min(1).max(4096),
  }),
  z.object({
    type: z.literal('queueControl'),
    action: queueActionSchema,
    jobIds: z.array(id).max(100000).optional(),
  }),
  /**
   * Moves the unfinished jobs of an SSH connection that ended to a live one
   * to the same server, where they resume. Main sends it only after checking
   * that both reach the same host, port, user and host key.
   */
  z.object({ type: z.literal('queueRebind'), from: connectionIdSchema, to: connectionIdSchema }),
  /** Asks for a full `queue` event with every job. */
  z.object({ type: z.literal('queueSnapshot') }),
]);
export type EngineRequest = z.infer<typeof engineRequestSchema>;

/** The server certificate as the engine saw it. Main decides whether to trust it. */
export const peerCertificateSchema = z.object({
  /** SHA-256 fingerprint, colon-separated upper-case hex. */
  fingerprint: z.string(),
  subject: z.string(),
  issuer: z.string(),
  validFrom: z.string(),
  validTo: z.string(),
  /** Node's authorizationError code (chain or dates), or null when the chain is trusted. */
  authorizationError: z.string().nullable(),
  /** Message of tls.checkServerIdentity, or null when the name matches. */
  hostnameError: z.string().nullable(),
});
export type PeerCertificate = z.infer<typeof peerCertificateSchema>;

export const engineEventSchema = z.union([
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('ftpStatus'),
      connectionId: connectionIdSchema,
      state: z.enum(['connecting', 'authenticating', 'ready']),
      message: z.string().optional(),
    }),
    /** Sent after the TLS handshake and before USER is sent. Nothing is sent until main replies. */
    z.object({
      type: z.literal('certificate'),
      requestId: id,
      connectionId: connectionIdSchema,
      certificate: peerCertificateSchema,
    }),
    /** The FTP connection ended. reason "auth": the server refused the user name or password. */
    z.object({
      type: z.literal('ftpClosed'),
      connectionId: connectionIdSchema,
      error: z.string().optional(),
      reason: z.enum(['auth', 'certificate', 'network', 'closed']),
    }),
    /** Jobs that changed and jobs removed. At most 4 per second, except for a snapshot. */
    z.object({
      type: z.literal('queue'),
      jobs: z.array(transferJobSchema),
      removed: z.array(z.string()),
      snapshot: z.boolean(),
    }),
  ]),
  z.object({ type: z.literal('result'), requestId: id, ok: z.literal(true), value: z.unknown() }),
  z.object({ type: z.literal('result'), requestId: id, ok: z.literal(false), error: z.string() }),
]);
export type EngineEvent = z.infer<typeof engineEventSchema>;

export const listValueSchema = z.object({ path: z.string(), entries: z.array(remoteEntrySchema) });
