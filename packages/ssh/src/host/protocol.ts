import { z } from 'zod';
import {
  activeForwardSchema,
  forwardSpecSchema,
  remoteEntrySchema,
  transferProgressSchema,
} from '@boafodesk/contracts';

/**
 * Messages between main and the remote-host utility process. Main sends
 * requests; the host answers with events. Both sides run our own code, but
 * each side checks the shape of what it receives. Passwords and passphrases
 * travel only inside `connect` plans and `reply` messages, and are never
 * written to logs or error messages.
 */

const id = z.string().min(1).max(128);
const port = z.number().int().min(1).max(65535);
const size = z.number().int().min(1).max(1000);

/** One SSH hop: a jump host or the target. Main resolves every setting. */
export const hopPlanSchema = z.object({
  /** "user@host:port", shown in prompts and status messages. */
  label: z.string(),
  host: z.string().min(1).max(255),
  port,
  username: z.string().min(1).max(255),
  /** Saved password from the SecretStore, tried once before asking. */
  password: z.string().max(4096).optional(),
  /** Saved passphrase for the identity files, tried once before asking. */
  passphrase: z.string().max(4096).optional(),
  /** Private key files to try, in order. */
  identityFiles: z.array(z.string().min(1).max(4096)).max(32),
  /**
   * True when the user named the key file. It is then tried before the
   * agent, whose keys could use up the server's attempt limit first.
   */
  keyFirst: z.boolean().optional(),
  /** Agent socket path, Windows pipe path or "pageant". Absent: no agent. */
  agent: z.string().min(1).max(4096).optional(),
  /** True if an answered password or passphrase may be saved for this hop. */
  canSave: z.boolean(),
});
export type HopPlan = z.infer<typeof hopPlanSchema>;

export const forwardRequestSchema = z.object({ forwardId: id, spec: forwardSpecSchema });

export const connectPlanSchema = z.object({
  /** Jump hosts in order, then the target. */
  hops: z.array(hopPlanSchema).min(1).max(9),
  /** Command carrying the first hop's connection, with %-tokens not yet replaced. */
  proxyCommand: z.string().min(1).max(4096).optional(),
  /** Milliseconds between keep-alive messages. 0 turns them off. */
  keepaliveIntervalMs: z.number().int().min(0),
  cols: size,
  rows: size,
  /** Forwards to start once the shell is open. */
  forwards: z.array(forwardRequestSchema).max(64),
  /** False: authenticate only, for SFTP. No shell is opened and `forwards` are not started. */
  shell: z.boolean().default(true),
});
export type ConnectPlan = z.infer<typeof connectPlanSchema>;

/** What the host asks main (and through it the user) during authentication. */
export const questionSchema = z.discriminatedUnion('kind', [
  /** retry is true when an earlier password for this hop was refused. */
  z.object({ kind: z.literal('password'), retry: z.boolean().optional() }),
  z.object({ kind: z.literal('passphrase'), keyPath: z.string() }),
  z.object({
    kind: z.literal('keyboard-interactive'),
    name: z.string(),
    instructions: z.string(),
    questions: z.array(z.object({ text: z.string(), echo: z.boolean() })).max(16),
  }),
]);
export type Question = z.infer<typeof questionSchema>;

export const hostReplySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hostKey'), accept: z.boolean() }),
  z.object({ kind: z.literal('secret'), value: z.string().max(4096) }),
  z.object({ kind: z.literal('answers'), values: z.array(z.string().max(4096)).max(16) }),
  z.object({ kind: z.literal('cancel') }),
]);
export type HostReply = z.infer<typeof hostReplySchema>;

const remotePath = z.string().min(1).max(4096);

export const hostCallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('forwardStart'), forwardId: id, spec: forwardSpecSchema }),
  z.object({ op: z.literal('forwardStop'), forwardId: id }),
  z.object({ op: z.literal('realpath'), path: remotePath }),
  z.object({ op: z.literal('list'), path: remotePath }),
  z.object({ op: z.literal('mkdir'), path: remotePath }),
  z.object({ op: z.literal('rename'), from: remotePath, to: remotePath }),
  z.object({ op: z.literal('delete'), path: remotePath }),
  z.object({
    op: z.literal('upload'),
    transferId: id,
    localPaths: z.array(z.string().min(1).max(4096)).min(1).max(1000),
    remoteDir: remotePath,
  }),
  z.object({
    op: z.literal('download'),
    transferId: id,
    remotePaths: z.array(remotePath).min(1).max(1000),
    localDir: z.string().min(1).max(4096),
  }),
]);
export type HostCall = z.infer<typeof hostCallSchema>;

export const hostRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('connect'), id, plan: connectPlanSchema }),
  /** Answers an `ask` or `hostKey` event. */
  z.object({ type: z.literal('reply'), requestId: id, reply: hostReplySchema }),
  z.object({ type: z.literal('write'), id, data: z.string() }),
  z.object({ type: z.literal('resize'), id, cols: size, rows: size }),
  z.object({ type: z.literal('disconnect'), id }),
  /** A request with a result, answered by a `result` event with the same requestId. */
  z.object({ type: z.literal('call'), id, requestId: id, call: hostCallSchema }),
  z.object({ type: z.literal('cancelTransfer'), transferId: id }),
  /** A message for the remote-host extension (the transfer engine). It validates the content. */
  z.object({ type: z.literal('transfer'), message: z.unknown() }),
  /** A message for the VNC bridge (packages/vnc). It validates the content. Ports travel beside it. */
  z.object({ type: z.literal('vnc'), message: z.unknown() }),
  z.object({ type: z.literal('shutdown') }),
]);
export type HostRequest = z.infer<typeof hostRequestSchema>;

/** Answers a `call` request. */
const resultEventSchema = z.union([
  z.object({
    type: z.literal('result'),
    requestId: id,
    ok: z.literal(true),
    value: z.unknown(),
  }),
  z.object({
    type: z.literal('result'),
    requestId: id,
    ok: z.literal(false),
    error: z.string(),
  }),
]);

const connectionEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('status'),
    id,
    state: z.enum(['connecting', 'authenticating', 'ready']),
    hop: z.string().optional(),
    message: z.string().optional(),
  }),
  /** A hop's server key. Main checks it against known_hosts and replies with accept or not. */
  z.object({
    type: z.literal('hostKey'),
    id,
    requestId: id,
    hopIndex: z.number().int().nonnegative(),
    keyType: z.string(),
    key: z.instanceof(Uint8Array),
  }),
  z.object({
    type: z.literal('ask'),
    id,
    requestId: id,
    hopIndex: z.number().int().nonnegative(),
    question: questionSchema,
  }),
  /** The password or passphrase answered under requestId worked, so main may save it. */
  z.object({ type: z.literal('secretOk'), id, requestId: id }),
  z.object({ type: z.literal('data'), id, data: z.string() }),
  z.object({ type: z.literal('forwards'), id, forwards: z.array(activeForwardSchema) }),
  z.object({ type: z.literal('progress'), id, progress: transferProgressSchema }),
  /** The connection ended. `error` is set when it failed or was refused. */
  z.object({ type: z.literal('closed'), id, error: z.string().optional() }),
]);

/** An event from the remote-host extension, passed to main without looking inside. */
const transferEventSchema = z.object({ type: z.literal('transfer'), event: z.unknown() });

/** An event from the VNC bridge, passed to main without looking inside. */
const vncEventSchema = z.object({ type: z.literal('vnc'), event: z.unknown() });

export const hostEventSchema = z.union([
  connectionEventSchema,
  resultEventSchema,
  transferEventSchema,
  vncEventSchema,
]);
export type HostEvent = z.infer<typeof hostEventSchema>;

export const listResultSchema = z.object({ path: z.string(), entries: z.array(remoteEntrySchema) });
