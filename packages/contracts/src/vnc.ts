import { z } from 'zod';
import { connectionIdSchema, profileIdSchema } from './remote';

/**
 * Shapes for the VNC viewer (M5.6). The VNC password never appears here
 * except in the requests the user types it into: main keeps it in the
 * SecretStore and hands it to the remote-host process, which signs in to the
 * server itself. The renderer's noVNC client only ever sees a session that
 * is already signed in (decision record 0025).
 */

export const vncSessionIdSchema = z.string().min(1).max(128);

/** A host name or address: no spaces or control characters. */
export const vncHostSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\s\p{Cc}]+$/u, 'Not a host name or address');

const port = z.number().int().min(1).max(65535);

/** The default VNC port, display :0. */
/** Longest clipboard text passed either way, in characters. Longer text is not passed. */
export const VNC_CLIPBOARD_MAX = 1024 * 1024;

export const VNC_DEFAULT_PORT = 5900;

/**
 * How to reach the VNC server. "ssh": through a saved SSH profile, with the
 * host and port as the SSH server sees them (often 127.0.0.1). "direct": a
 * plain TCP connection, which the tab warns about every time.
 */
export const vncRouteSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('direct') }),
  z.object({ kind: z.literal('ssh'), sshProfileId: profileIdSchema }),
]);
export type VncRoute = z.infer<typeof vncRouteSchema>;

/** A saved VNC connection, in <userData>/vnc-profiles.json. */
export const vncProfileSchema = z.object({
  id: profileIdSchema,
  name: z.string().min(1).max(255),
  /** Folder in the list, segments joined with "/". Empty for the top level. */
  folder: z.string().max(1024).default(''),
  host: vncHostSchema,
  port: port.default(VNC_DEFAULT_PORT),
  route: vncRouteSchema.default({ kind: 'direct' }),
  /** True if a password is saved for this profile. Set by main, ignored on save. */
  hasPassword: z.boolean().default(false),
});
export type VncProfile = z.infer<typeof vncProfileSchema>;

/** What to connect to: a saved profile, or a quick-connect target. */
export const vncTargetSchema = z.union([
  z.object({ profileId: profileIdSchema }),
  z.object({ host: vncHostSchema, port: port.default(VNC_DEFAULT_PORT), route: vncRouteSchema }),
]);
export type VncTarget = z.infer<typeof vncTargetSchema>;

export const vncSessionStateSchema = z.enum([
  'connecting',
  'authenticating',
  'ready',
  'closed',
  'error',
]);
export type VncSessionState = z.infer<typeof vncSessionStateSchema>;

/**
 * Why a session ended, so the tab can word it. "auth-failed": the server
 * refused the password. "unsupported-auth": the server offers no sign-in
 * method this version supports (None or VNC password). "not-vnc": the other
 * end did not answer like a VNC server. "unreachable": the TCP connection or
 * the SSH tunnel could not be opened. "lost": the connection dropped.
 * "closed": the user or the app ended it.
 */
export const vncCloseReasonSchema = z.enum([
  'auth-failed',
  'unsupported-auth',
  'not-vnc',
  'unreachable',
  'lost',
  'closed',
]);
export type VncCloseReason = z.infer<typeof vncCloseReasonSchema>;

/** A question for the user while a session signs in. */
export const vncPromptSchema = z.object({
  kind: z.literal('password'),
  /** "host:port" as the user gave it, shown in the prompt. */
  server: z.string().max(300),
  /** True when the server refused an earlier password in this session. */
  retry: z.boolean(),
  /** True when the session belongs to a saved profile, so the password can be saved. */
  canSave: z.boolean(),
});
export type VncPrompt = z.infer<typeof vncPromptSchema>;

export const vncPromptAnswerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('secret'), value: z.string().max(4096), save: z.boolean() }),
  /** The user closed the prompt. The session ends. */
  z.object({ kind: z.literal('cancel') }),
]);
export type VncPromptAnswer = z.infer<typeof vncPromptAnswerSchema>;

/** What the tab may change on a live session. Main passes it to remote-host, which enforces it. */
export const vncSessionOptionsSchema = z.object({
  /** True: remote-host drops every key, pointer and clipboard message to the server. */
  viewOnly: z.boolean(),
  /** True: text copied here may be sent to the server. */
  clipboardToServer: z.boolean(),
});
export type VncSessionOptions = z.infer<typeof vncSessionOptionsSchema>;

/** The SSH connection a session runs through, opened by the tab with connectSshWithoutShell. */
export const vncTunnelSchema = z.object({ sshConnectionId: connectionIdSchema });
