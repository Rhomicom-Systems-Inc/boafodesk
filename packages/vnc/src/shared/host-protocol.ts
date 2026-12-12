import { z } from 'zod';
import {
  connectionIdSchema,
  vncCloseReasonSchema,
  vncHostSchema,
  vncSessionIdSchema,
  vncSessionOptionsSchema,
} from '@boafodesk/contracts';

/**
 * Messages between main (packages/vnc/src/main) and the VNC bridge in the
 * remote-host process (packages/vnc/src/host). They travel inside the
 * remote-host's `vnc` request and event types. Both sides validate what they
 * receive. The password travels only in `password` messages, from main to
 * the bridge, and is never put in an event, a log line or an error text.
 *
 * Only main opens sessions. The bridge takes a destination from nothing but
 * an `open` message, and a MessagePort only with an `attach` message for a
 * session main opened. Nothing that arrives on a port can change where a
 * session connects.
 */

const requestId = z.string().min(1).max(128);
const port = z.number().int().min(1).max(65535);

/** Where the bridge connects: straight from this machine, or through a live SSH connection. */
export const bridgeRouteSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('direct') }),
  z.object({ kind: z.literal('ssh'), connectionId: connectionIdSchema }),
]);
export type BridgeRoute = z.infer<typeof bridgeRouteSchema>;

export const bridgeRequestSchema = z.discriminatedUnion('op', [
  /**
   * Opens the TCP stream (or tunnel), checks the RFB banner, negotiates the
   * version and signs in. Sends `ask` when the server wants a password.
   * Starts view-only with the clipboard off.
   */
  z.object({
    op: z.literal('open'),
    sessionId: vncSessionIdSchema,
    host: vncHostSchema,
    port,
    route: bridgeRouteSchema,
  }),
  /** Answers an `ask`. null: the user cancelled, so the session ends. */
  z.object({
    op: z.literal('password'),
    sessionId: vncSessionIdSchema,
    requestId,
    password: z.string().max(4096).nullable(),
  }),
  /**
   * Hands the session to a renderer: the request carries one MessagePort.
   * The first attach of a session uses the stream already signed in. A later
   * attach (the tab moved to another window) opens and signs in a new stream
   * first with the password kept in memory, then closes the old stream and
   * the old port; if the server refuses a second viewer it closes the old
   * stream first. It never asks for a password again: if the kept password
   * fails, the session ends with auth-failed.
   */
  z.object({ op: z.literal('attach'), sessionId: vncSessionIdSchema }),
  z.object({
    op: z.literal('options'),
    sessionId: vncSessionIdSchema,
    options: vncSessionOptionsSchema,
  }),
  /** Ends the session and wipes its password. */
  z.object({ op: z.literal('close'), sessionId: vncSessionIdSchema }),
]);
export type BridgeRequest = z.infer<typeof bridgeRequestSchema>;

export const bridgeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('status'),
    sessionId: vncSessionIdSchema,
    state: z.enum(['connecting', 'authenticating', 'ready']),
    /** With ready: the desktop name, capped at 256 characters with control characters removed. */
    desktopName: z.string().max(256).optional(),
  }),
  /** The server wants a VNC password. retry: it refused one earlier in this session. */
  z.object({
    type: z.literal('ask'),
    sessionId: vncSessionIdSchema,
    requestId,
    retry: z.boolean(),
  }),
  /** The password answered under requestId worked, so main may save it. */
  z.object({ type: z.literal('passwordOk'), sessionId: vncSessionIdSchema, requestId }),
  /**
   * The session ended. Sent once per session, also for one main never opened
   * or that was already gone when a request named it (reason "closed").
   */
  z.object({
    type: z.literal('closed'),
    sessionId: vncSessionIdSchema,
    reason: vncCloseReasonSchema,
    /** Short text for the user. No password, no path. */
    message: z.string().max(1000).optional(),
  }),
]);
export type BridgeEvent = z.infer<typeof bridgeEventSchema>;

/**
 * The MessagePort between the bridge and the VNC tab.
 *
 * Bridge to tab: ArrayBuffer chunks of the RFB stream as a server would send
 * them right after the security handshake. The bridge plays the server's
 * side of the handshake to noVNC: "RFB 003.008\n", one security type (None),
 * SecurityResult OK, then, after noVNC's ClientInit, the real ServerInit.
 * Then server messages follow.
 *
 * Tab to bridge: ArrayBuffer chunks of the client's RFB stream, at most
 * PORT_MAX_CHUNK bytes each, and acknowledgements `{ ack: n }` for n bytes
 * the tab has handed to noVNC. The bridge stops reading from the server
 * while more than PORT_WINDOW bytes are unacknowledged. Anything else on the
 * port ends the session.
 */
export const PORT_MAX_CHUNK = 64 * 1024;
export const PORT_WINDOW = 8 * 1024 * 1024;

export const portAckSchema = z.object({ ack: z.number().int().min(1).max(PORT_WINDOW) });
export type PortAck = z.infer<typeof portAckSchema>;

/** The largest framebuffer the bridge passes on. A bigger ServerInit or resize ends the session. */
export const MAX_FRAMEBUFFER_SIDE = 16_384;
