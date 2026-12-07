import { z } from 'zod';

/**
 * Every IPC channel between a renderer and main is declared here, with a zod
 * schema for each direction. Main validates every request against its schema
 * and checks the sender frame before calling a handler. Renderers never see
 * a channel that is not listed here.
 */

const windowId = z.number().int().nonnegative();
const tabId = z.string().min(1).max(128);
const sessionId = z.string().min(1).max(128);

export const serializedTabSchema = z.object({
  id: tabId,
  kind: z.string().min(1).max(64),
  title: z.string().max(512),
  state: z.unknown(),
});
export type SerializedTab = z.infer<typeof serializedTabSchema>;

export const updateStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('idle') }),
  z.object({ state: z.literal('checking') }),
  z.object({ state: z.literal('none') }),
  z.object({
    state: z.literal('available'),
    version: z.string(),
    downloadUrl: z.string().url().optional(),
  }),
  z.object({ state: z.literal('downloading'), percent: z.number().min(0).max(100) }),
  z.object({ state: z.literal('ready'), version: z.string() }),
  z.object({ state: z.literal('error'), message: z.string() }),
]);
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

/** Request/response channels, called with `invoke` from a renderer. */
export const invokeChannels = {
  'app:info': {
    request: z.void(),
    response: z.object({
      name: z.string(),
      version: z.string(),
      platform: z.string(),
      arch: z.string(),
      locale: z.string(),
    }),
  },
  'window:create': {
    request: z.object({ tabs: z.array(serializedTabSchema).max(100).optional() }),
    response: z.object({ windowId }),
  },
  'window:list': {
    request: z.void(),
    response: z.array(z.object({ windowId, title: z.string() })),
  },
  /** Move a tab to another window (or a new one when targetWindowId is absent). */
  /** Sent once by a renderer after it subscribes to tab:adopt. Tabs sent to it before then are queued. */
  'window:ready': {
    request: z.void(),
    response: z.void(),
  },
  'tab:transfer': {
    request: z.object({ tab: serializedTabSchema, targetWindowId: windowId.optional() }),
    response: z.object({ windowId }),
  },
  /** Unsaved buffers live in main so they survive tab moves and renderer crashes. */
  'buffer:get': {
    request: z.object({ bufferId: z.string().min(1).max(128) }),
    response: z.object({ text: z.string(), dirty: z.boolean() }).nullable(),
  },
  'buffer:set': {
    request: z.object({
      bufferId: z.string().min(1).max(128),
      text: z.string().max(64 * 1024 * 1024),
      dirty: z.boolean(),
    }),
    response: z.void(),
  },
  /** Frees a buffer when its tab is closed. Not called when a tab moves. */
  'buffer:delete': {
    request: z.object({ bufferId: z.string().min(1).max(128) }),
    response: z.void(),
  },
  'pty:spawn': {
    request: z.object({
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
      cwd: z.string().max(4096).optional(),
    }),
    response: z.object({ sessionId }),
  },
  /** Attach a renderer to a live pty session, e.g. after a tab moved windows. */
  'pty:attach': {
    request: z.object({ sessionId }),
    response: z.object({ scrollback: z.string() }).nullable(),
  },
  'pty:write': {
    request: z.object({ sessionId, data: z.string().max(1024 * 1024) }),
    response: z.void(),
  },
  'pty:resize': {
    request: z.object({
      sessionId,
      cols: z.number().int().min(1).max(1000),
      rows: z.number().int().min(1).max(1000),
    }),
    response: z.void(),
  },
  'pty:kill': {
    request: z.object({ sessionId }),
    response: z.void(),
  },
  'updater:check': {
    request: z.void(),
    response: updateStatusSchema,
  },
  /** The last status main sent, for a window that starts listening late. */
  'updater:getStatus': {
    request: z.void(),
    response: updateStatusSchema,
  },
  'updater:install': {
    request: z.void(),
    response: z.void(),
  },
  /** Opens the release page in the default browser (macOS update path before M5). */
  'updater:openDownload': {
    request: z.void(),
    response: z.void(),
  },
} as const;

/** One-way events sent from main to a renderer. */
export const eventChannels = {
  'tab:adopt': z.object({ tab: serializedTabSchema }),
  'pty:data': z.object({ sessionId, data: z.string() }),
  'pty:exit': z.object({
    sessionId,
    exitCode: z.number().int(),
    signal: z.number().int().optional(),
  }),
  'updater:status': updateStatusSchema,
} as const;

export type InvokeChannel = keyof typeof invokeChannels;
export type EventChannel = keyof typeof eventChannels;

export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof invokeChannels)[C]['request']>;
export type InvokeResponse<C extends InvokeChannel> = z.output<
  (typeof invokeChannels)[C]['response']
>;
export type EventPayload<C extends EventChannel> = z.output<(typeof eventChannels)[C]>;

export function isInvokeChannel(value: unknown): value is InvokeChannel {
  return typeof value === 'string' && Object.hasOwn(invokeChannels, value);
}

export function isEventChannel(value: unknown): value is EventChannel {
  return typeof value === 'string' && Object.hasOwn(eventChannels, value);
}

/** The API the preload script exposes on `window.kentedesk`. */
export interface KentedeskApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: InvokeRequest<C> extends void ? [] : [request: InvokeRequest<C>]
  ): Promise<InvokeResponse<C>>;
  /** Subscribes to a main-to-renderer event. Returns an unsubscribe function. */
  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void;
  /** The id of the window this renderer runs in. */
  readonly windowId: number;
  readonly platform: string;
}
