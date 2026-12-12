import { z } from 'zod';
import type { BoafodeskApi } from './ipc';
import {
  connectionIdSchema,
  profileIdSchema,
  type RemoteEntry,
  type SshConnectionState,
  type SshProfile,
  type SshTarget,
} from './remote';
import type { MainMessagePort } from './register';
import type { WorkbenchServices } from './workbench';

/**
 * Shapes for file transfer (M3): FTP and FTPS sites, the transfer queue,
 * remote file editing and session importers. As in remote.ts, no password
 * ever appears here except in requests the user types into.
 */

const hostName = z.string().min(1).max(255);
const port = z.number().int().min(1).max(65535);
const remotePath = z.string().min(1).max(4096);
const absPath = z.string().min(1).max(4096);
const jobId = z.string().min(1).max(128);

/** "none" is plain FTP. "explicit" sends AUTH TLS on port 21. "implicit" starts TLS at once, usually on port 990. */
export const ftpSecuritySchema = z.enum(['none', 'explicit', 'implicit']);
export type FtpSecurity = z.infer<typeof ftpSecuritySchema>;

/** A saved FTP or FTPS server. SFTP servers are SSH profiles. */
export const transferSiteSchema = z.object({
  id: profileIdSchema,
  name: z.string().min(1).max(255),
  /** Folder in the site tree, segments joined with "/". Empty for the top level. */
  folder: z.string().max(1024).default(''),
  host: hostName,
  /** Absent: 21, or 990 for implicit TLS. */
  port: port.optional(),
  security: ftpSecuritySchema.default('explicit'),
  /** Absent: anonymous login. */
  username: z.string().max(255).optional(),
  /** Remote folder to open first. Absent: the login folder. */
  remoteDir: z.string().max(4096).optional(),
  /** Connections used for transfers to this server. Absent: the transfer.maxConnectionsPerServer setting. */
  maxConnections: z.number().int().min(1).max(10).optional(),
  /** True if a password is saved for this site. Set by main, ignored on save. */
  hasPassword: z.boolean().default(false),
});
export type TransferSite = z.infer<typeof transferSiteSchema>;

/** What to connect to over FTP: a saved site, or a quick-connect target. */
export const ftpTargetSchema = z.union([
  z.object({ siteId: profileIdSchema }),
  z.object({
    host: hostName,
    port: port.optional(),
    username: z.string().max(255).optional(),
    security: ftpSecuritySchema,
  }),
]);
export type FtpTarget = z.infer<typeof ftpTargetSchema>;

/** Why a server certificate needs the user's decision. */
export const certificateProblemSchema = z.enum([
  /** Not signed by a trusted authority (includes self-signed). */
  'untrusted',
  'expired',
  'not-yet-valid',
  /** Valid, but issued for another host name. */
  'hostname-mismatch',
  /** The user accepted a different certificate for this server before. */
  'changed',
]);
export type CertificateProblem = z.infer<typeof certificateProblemSchema>;

export const certificateInfoSchema = z.object({
  /** "host:port" */
  server: z.string(),
  /** SHA-256 of the DER certificate, colon-separated upper-case hex, as Node prints it. */
  fingerprint: z.string(),
  subject: z.string(),
  issuer: z.string(),
  validFrom: z.string(),
  validTo: z.string(),
  problems: z.array(certificateProblemSchema).min(1),
  /** Fingerprint accepted earlier for this server, when problems includes "changed". */
  knownFingerprint: z.string().nullable(),
});
export type CertificateInfo = z.infer<typeof certificateInfoSchema>;

/** Something the user must answer while an FTP connection is set up. */
export const ftpPromptSchema = z.discriminatedUnion('kind', [
  /** Password for `server` ("user@host:port"). */
  z.object({ kind: z.literal('password'), server: z.string(), canSave: z.boolean() }),
  /** The certificate is not trusted. Accepting it remembers its fingerprint for this server. */
  z.object({ kind: z.literal('certificate'), certificate: certificateInfoSchema }),
]);
export type FtpPrompt = z.infer<typeof ftpPromptSchema>;

export const ftpPromptAnswerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('secret'),
    value: z.string().max(4096),
    /** Save the password for this site after it worked. */
    save: z.boolean().default(false),
  }),
  z.object({ kind: z.literal('certificate'), accept: z.boolean() }),
  /** The user closed the prompt. The connection attempt ends. */
  z.object({ kind: z.literal('cancel') }),
]);
export type FtpPromptAnswer = z.infer<typeof ftpPromptAnswerSchema>;

export const transferDirectionSchema = z.enum(['upload', 'download']);
export type TransferDirection = z.infer<typeof transferDirectionSchema>;

export const transferJobStateSchema = z.enum([
  'queued',
  'running',
  'paused',
  'done',
  'error',
  'cancelled',
]);
export type TransferJobState = z.infer<typeof transferJobStateSchema>;

/** One file in the transfer queue. Folders are expanded into one job per file. */
export const transferJobSchema = z.object({
  jobId,
  /** The queue:add request this job came from. */
  batchId: jobId,
  /** SSH connection id (SFTP) or FTP connection id. */
  connectionId: connectionIdSchema,
  /** Server shown in the queue, e.g. "alice@example.com:21 (FTPS)". */
  server: z.string(),
  direction: transferDirectionSchema,
  localPath: absPath,
  remotePath,
  /** Null until the size is known. */
  bytesTotal: z.number().nonnegative().nullable(),
  bytesDone: z.number().nonnegative(),
  /** Bytes per second over the last few seconds while running, else 0. */
  rate: z.number().nonnegative(),
  state: transferJobStateSchema,
  error: z.string().optional(),
  /** Attempts so far, counting automatic retries. */
  attempts: z.number().int().nonnegative(),
});
export type TransferJob = z.infer<typeof transferJobSchema>;

export const queueActionSchema = z.enum([
  'pause',
  'resume',
  /** Queues failed or cancelled jobs again. They resume from where they stopped. */
  'retry',
  'cancel',
  /** Drops finished, failed and cancelled jobs from the list. Running jobs are kept. */
  'remove',
]);
export type QueueAction = z.infer<typeof queueActionSchema>;

/** A local folder entry, with the same fields as a remote one. */
export type LocalEntry = RemoteEntry;

/** Formats an importer reads. OpenSSH config import stays in ssh:config:import. */
export const importSourceSchema = z.enum(['filezilla', 'putty', 'mobaxterm', 'tabby']);
export type ImportSource = z.infer<typeof importSourceSchema>;

export const importResultSchema = z.object({
  sshProfiles: z.number().int().nonnegative(),
  transferSites: z.number().int().nonnegative(),
  /** Passwords and passphrases written to the SecretStore. */
  secrets: z.number().int().nonnegative(),
  /** Entries left out, e.g. duplicates, unsupported protocols or passwords protected by the other app's master password. */
  skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type ImportResult = z.infer<typeof importResultSchema>;

export const remoteEditStateSchema = z.enum(['uploading', 'uploaded', 'conflict', 'error']);
export type RemoteEditState = z.infer<typeof remoteEditStateSchema>;

// ---- Interfaces between packages (not sent over IPC) ----

/**
 * One session on a remote file system: an SFTP channel or an FTP control
 * connection. Paths are absolute POSIX paths on the server. Implemented by
 * packages/ssh (SFTP) and packages/transfer (FTP), used by the transfer
 * engine in the remote-host process. One instance runs one operation at a
 * time; the engine opens several for parallel transfers.
 */
export interface RemoteFs {
  /** "." resolves to the login folder. */
  realpath(path: string): Promise<string>;
  /** Entries of a folder, without "." and "..". */
  list(path: string): Promise<RemoteEntry[]>;
  /** Null if the path does not exist. `name` is the last path segment. */
  stat(path: string): Promise<RemoteEntry | null>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Deletes a file or a symlink. */
  removeFile(path: string): Promise<void>;
  /** Deletes an empty folder. */
  removeDir(path: string): Promise<void>;
  /**
   * Reads a file from byte `offset` to its end. Aborting `signal` ends the
   * iteration with an AbortError and leaves the session usable or closed.
   */
  read(path: string, offset: number, signal: AbortSignal): AsyncIterable<Uint8Array>;
  /**
   * Writes `data` into a file starting at byte `offset`. Offset 0 creates or
   * truncates the file. A larger offset keeps the first `offset` bytes and
   * replaces the rest (FTP: REST + STOR, or APPE when offset equals the size).
   */
  write(
    path: string,
    data: AsyncIterable<Uint8Array>,
    offset: number,
    signal: AbortSignal,
  ): Promise<void>;
  /** Ends the session. Safe to call twice. */
  close(): Promise<void>;
  /** True once the session is closed or broken and must not be used again. */
  readonly closed: boolean;
}

/** What the remote-host process gives an extension such as the transfer engine. */
export interface RemoteHostExtensionContext {
  /** Sends an event to main, where RemoteHostAccess.onTransferEvent hands it on. */
  emit(event: unknown): void;
  /**
   * Opens a new SFTP channel on a live SSH connection of this process.
   * Rejects if the connection does not exist or is not ready.
   */
  openSftp(connectionId: string): Promise<RemoteFs>;
  /**
   * Opens a TCP stream to host:port as the SSH server of a live, ready
   * connection sees it (ssh2 forwardOut). No local port is bound. Rejects if
   * the connection does not exist, is not ready, or the server refuses.
   */
  openTunnel(connectionId: string, host: string, port: number): Promise<TunnelStream>;
}

/**
 * A byte stream through an SSH connection: a Node Duplex (an ssh2 channel),
 * kept structural so this package does not depend on Node's types.
 */
export interface TunnelStream {
  write(chunk: Uint8Array): boolean;
  end(): void;
  destroy(): void;
  pause(): void;
  resume(): void;
  on(event: 'data', listener: (chunk: Uint8Array) => void): this;
  on(event: 'drain' | 'close' | 'end', listener: () => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
}

/** Messages from main may carry MessagePorts. In the remote-host process they arrive here. */
export interface RemoteHostPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): this;
  on(event: 'close', listener: () => void): this;
  start(): void;
  close(): void;
}

/** Code that runs inside the remote-host process next to the SSH connections. */
export interface RemoteHostExtension {
  /**
   * A message from main sent with RemoteHostAccess.postTransfer (or postVnc).
   * Validate it. `ports` holds any MessagePorts sent with it.
   */
  handle(message: unknown, ports: readonly RemoteHostPort[]): void;
  /** An SSH connection of this process closed. */
  connectionClosed(connectionId: string): void;
  /** The process is about to exit. */
  shutdown(): Promise<void>;
}

export type CreateRemoteHostExtension = (
  context: RemoteHostExtensionContext,
) => RemoteHostExtension;

/** Main's view of the remote-host process, provided by packages/ssh as MainServices.remoteHost. */
export interface RemoteHostAccess {
  /** Sends a message to the transfer engine in the remote-host process, starting the process if needed. */
  postTransfer(message: unknown): void;
  /** Events the transfer engine emitted. Not validated: the listener validates. */
  onTransferEvent(listener: (event: unknown) => void): () => void;
  /** The remote-host process ended unexpectedly. Every connection and all engine state are gone. */
  onCrash(listener: () => void): () => void;
  /** "user@host:port" of a live SSH connection, or null if there is none with this id. */
  sshConnectionLabel(connectionId: string): string | null;
  /** Called after an SSH connection ends, for any reason. */
  onSshConnectionClosed(listener: (connectionId: string) => void): () => void;
  /**
   * True when `closedId` is an SSH connection that has ended and `liveId` is
   * a live, authenticated one to the same target: same host, port, user name
   * and verified host key. `windowId` must have owned `closedId` when it
   * ended and must own `liveId` now. Main checks this before moving queued
   * transfers from one connection to the other.
   */
  sameSshTarget(closedId: string, liveId: string, windowId: number): boolean;
  /** Sends a message, and optionally MessagePorts, to the VNC bridge in the remote-host process. */
  postVnc(message: unknown, ports?: readonly MainMessagePort[]): void;
  /** Events the VNC bridge emitted. Not validated: the listener validates. */
  onVncEvent(listener: (event: unknown) => void): () => void;
  /** True if the SSH connection exists, is ready, and `windowId` owns it. */
  sshConnectionReady(connectionId: string, windowId: number): boolean;
  /** Moves an SSH connection to `windowId`, as ssh:attach does. False if it no longer exists. */
  adoptSshConnection(connectionId: string, windowId: number): boolean;
  /** Ends an SSH connection, whichever window owns it. Does nothing if it is gone. */
  closeSshConnection(connectionId: string): void;
}

/** Saved SSH profiles, provided by packages/ssh as MainServices.sshProfiles (used by importers). */
export interface SshProfileWriter {
  list(): Promise<readonly SshProfile[]>;
  /**
   * Saves a new profile (id chosen by the caller) and its secrets. Broadcasts
   * ssh:profilesChanged. Secrets are skipped, not an error, when the
   * SecretStore is unavailable; the result says whether they were saved.
   */
  add(
    profile: SshProfile,
    secrets: { password?: string; passphrase?: string },
  ): Promise<{ secretsSaved: number }>;
}

/** Saved FTP sites, provided by packages/transfer as MainServices.transferSites (used by importers). */
export interface TransferSiteWriter {
  list(): Promise<readonly TransferSite[]>;
  /** Same rules as SshProfileWriter.add. Broadcasts transfer:sitesChanged. */
  add(site: TransferSite, secrets: { password?: string }): Promise<{ secretsSaved: number }>;
}

/**
 * Opens an SSH connection without a shell, for SFTP. Prompts (password,
 * passphrase, keyboard-interactive, unknown host key) are shown inside
 * `promptHost`. Implemented by packages/ssh as `@boafodesk/ssh/connect`.
 * Resolves once the connection is ready; rejects with an Error whose message
 * can be shown when it fails, is refused or the user cancels.
 */
export type ConnectSshWithoutShell = (options: {
  readonly api: BoafodeskApi;
  readonly services: WorkbenchServices;
  readonly target: SshTarget;
  readonly promptHost: HTMLElement;
  readonly onStatus?: (state: SshConnectionState, message?: string) => void;
  readonly signal?: AbortSignal;
}) => Promise<{ connectionId: string; title: string }>;
