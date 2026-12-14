import { z } from 'zod';

/**
 * Shapes shared by the SSH, SFTP and vault packages (M2). Passwords,
 * passphrases and other secrets never appear in these shapes: they live in
 * the SecretStore in main and reach the remote-host process per connection.
 */

export const connectionIdSchema = z.string().min(1).max(128);
export const profileIdSchema = z.string().min(1).max(128);

const hostName = z.string().min(1).max(255);
const port = z.number().int().min(1).max(65535);
const bindPort = z.number().int().min(0).max(65535);

/** One port forward. Port 0 for a local or dynamic bind means "any free port". */
export const forwardSpecSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('local'),
    bindHost: hostName.default('127.0.0.1'),
    bindPort,
    destHost: hostName,
    destPort: port,
  }),
  z.object({
    type: z.literal('remote'),
    bindHost: hostName.default('127.0.0.1'),
    bindPort,
    destHost: hostName,
    destPort: port,
  }),
  z.object({
    type: z.literal('dynamic'),
    bindHost: hostName.default('127.0.0.1'),
    bindPort,
  }),
]);
export type ForwardSpec = z.infer<typeof forwardSpecSchema>;

/** A host to go through before the target, like OpenSSH's ProxyJump. */
export const jumpHostSchema = z.object({
  host: hostName,
  port: port.default(22),
  username: z.string().max(255).optional(),
  /** Use this saved profile's settings and secrets for the hop. */
  profileId: profileIdSchema.optional(),
});
export type JumpHost = z.infer<typeof jumpHostSchema>;

/** A saved SSH session, shown in the session tree. */
export const sshProfileSchema = z.object({
  id: profileIdSchema,
  name: z.string().min(1).max(255),
  /** Folder in the session tree, segments joined with "/". Empty for the top level. */
  folder: z.string().max(1024).default(''),
  host: hostName,
  port: port.default(22),
  username: z.string().max(255).optional(),
  /** Private key file. Its passphrase, if any, is in the SecretStore. */
  identityFile: z.string().max(4096).optional(),
  /** Try the SSH agent (ssh-agent, Pageant or the Windows OpenSSH agent pipe). */
  useAgent: z.boolean().default(true),
  jumpHosts: z.array(jumpHostSchema).max(8).default([]),
  /** Command whose stdin and stdout carry the connection. %h, %p and %r are replaced. */
  proxyCommand: z.string().max(4096).optional(),
  forwards: z.array(forwardSpecSchema).max(64).default([]),
  /** Seconds between keep-alive messages. 0 turns them off. */
  keepAliveInterval: z.number().int().min(0).max(3600).default(30),
  /** True if a password is saved for this profile. Set by main, ignored on save. */
  hasPassword: z.boolean().default(false),
  /** True if a key passphrase is saved for this profile. Set by main, ignored on save. */
  hasPassphrase: z.boolean().default(false),
});
export type SshProfile = z.infer<typeof sshProfileSchema>;

/** What to connect to: a saved profile, or a quick-connect target ("user@host:port" or a Host alias from ~/.ssh/config). */
export const sshTargetSchema = z.union([
  z.object({ profileId: profileIdSchema }),
  z.object({
    host: hostName,
    port: port.optional(),
    username: z.string().max(255).optional(),
    /** Private key file to try first, as a profile's identityFile. */
    identityFile: z.string().min(1).max(4096).optional(),
  }),
]);
export type SshTarget = z.infer<typeof sshTargetSchema>;

export const sshConnectionStateSchema = z.enum([
  'connecting',
  'authenticating',
  'ready',
  'closed',
  'error',
]);
export type SshConnectionState = z.infer<typeof sshConnectionStateSchema>;

/** Something the user must answer while a connection is set up. */
export const sshPromptSchema = z.discriminatedUnion('kind', [
  /** Password for `hop` (user@host:port). retry: an earlier password was refused. */
  z.object({
    kind: z.literal('password'),
    hop: z.string(),
    canSave: z.boolean(),
    retry: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('passphrase'),
    hop: z.string(),
    keyPath: z.string(),
    canSave: z.boolean(),
  }),
  /** Keyboard-interactive questions, e.g. a one-time code. One answer per question. */
  z.object({
    kind: z.literal('keyboard-interactive'),
    hop: z.string(),
    name: z.string(),
    instructions: z.string(),
    questions: z.array(z.object({ text: z.string(), echo: z.boolean() })).max(16),
  }),
  /** The host is not in any known_hosts file. Accepting stores the key in Boafodesk's own known_hosts. */
  z.object({
    kind: z.literal('host-key-unknown'),
    hop: z.string(),
    keyType: z.string(),
    /** "SHA256:" followed by unpadded base64, as OpenSSH prints it. */
    fingerprint: z.string(),
  }),
]);
export type SshPrompt = z.infer<typeof sshPromptSchema>;

export const sshPromptAnswerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('secret'),
    value: z.string().max(4096),
    /** Save the password or passphrase to the SecretStore for this profile. */
    save: z.boolean().default(false),
  }),
  z.object({ kind: z.literal('answers'), values: z.array(z.string().max(4096)).max(16) }),
  z.object({ kind: z.literal('host-key'), accept: z.boolean() }),
  /** The user closed the prompt. The connection attempt ends. */
  z.object({ kind: z.literal('cancel') }),
]);
export type SshPromptAnswer = z.infer<typeof sshPromptAnswerSchema>;

/** A known_hosts entry did not match the key the server sent. The connection is refused. */
export const hostKeyMismatchSchema = z.object({
  hop: z.string(),
  keyType: z.string(),
  fingerprint: z.string(),
  /** Fingerprint of the key on file, when the type matches. */
  knownFingerprint: z.string().nullable(),
  /** File and 1-based line of the entry that did not match, or that revoked the key. */
  file: z.string(),
  line: z.number().int().positive(),
  reason: z.enum(['changed', 'revoked']),
});
export type HostKeyMismatch = z.infer<typeof hostKeyMismatchSchema>;

export const activeForwardSchema = z.object({
  forwardId: z.string().min(1).max(128),
  spec: forwardSpecSchema,
  /** The port actually bound (differs from spec.bindPort when that was 0). */
  boundPort: z.number().int().min(0).max(65535).nullable(),
  state: z.enum(['starting', 'listening', 'error', 'stopped']),
  error: z.string().optional(),
});
export type ActiveForward = z.infer<typeof activeForwardSchema>;

export const remoteEntrySchema = z.object({
  name: z.string(),
  type: z.enum(['file', 'directory', 'symlink', 'other']),
  size: z.number().nonnegative(),
  mtimeMs: z.number(),
  /** POSIX permission bits. */
  mode: z.number().int().nonnegative(),
});
export type RemoteEntry = z.infer<typeof remoteEntrySchema>;

export const transferProgressSchema = z.object({
  transferId: z.string().min(1).max(128),
  connectionId: connectionIdSchema,
  direction: z.enum(['upload', 'download']),
  /** The file being moved now, remote path for uploads, local path for downloads. */
  file: z.string(),
  filesDone: z.number().int().nonnegative(),
  filesTotal: z.number().int().nonnegative(),
  bytesDone: z.number().nonnegative(),
  bytesTotal: z.number().nonnegative(),
  state: z.enum(['running', 'done', 'error', 'cancelled']),
  error: z.string().optional(),
});
export type TransferProgress = z.infer<typeof transferProgressSchema>;

export const vaultStatusSchema = z.object({
  /**
   * Where secrets go. "os": encrypted with the OS key store (safeStorage).
   * "vault": the master-password vault. "none": nowhere yet, because the OS
   * store is unavailable and no vault exists.
   */
  backend: z.enum(['os', 'vault', 'none']),
  /** True if the OS key store can be used (false on Linux with the basic_text backend). */
  osAvailable: z.boolean(),
  vaultExists: z.boolean(),
  /** True while the vault exists but its key is not in memory. */
  locked: z.boolean(),
});
export type VaultStatus = z.infer<typeof vaultStatusSchema>;

export const shellInfoSchema = z.object({
  /** Stable id, stored in terminal tab state, e.g. "default", "zsh", "pwsh", "wsl:Ubuntu". */
  id: z.string().min(1).max(256),
  name: z.string(),
});
export type ShellInfo = z.infer<typeof shellInfoSchema>;
