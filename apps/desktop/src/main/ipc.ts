import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebFrameMain } from 'electron';
import {
  eventChannels,
  invokeChannels,
  isInvokeChannel,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeHandler,
  type IpcSender,
} from '@kentedesk/contracts';
import type { WindowManager } from './windows';

/** Internal channel the preload uses once, synchronously, to learn its window id. */
export const WINDOW_ID_CHANNEL = 'kd:window-id';

/**
 * Decides whether a frame may talk to main: it must be the top frame of a
 * window we created, showing our own renderer.
 */
export type FrameGuard = (frame: WebFrameMain | null) => boolean;

/** The part of the window manager the router needs. */
export type RouterWindows = Pick<WindowManager, 'get' | 'fromWebContents'>;

/**
 * Routes typed IPC between renderers and main.
 *
 * A renderer only ever sees one of three fixed error messages. The cause
 * (validation issues, handler errors, stack traces) is logged in main and
 * never crosses the process boundary, because it can hold paths, host names
 * or other internal details.
 */
export class IpcRouter {
  private readonly registered = new Set<InvokeChannel>();

  constructor(
    private readonly windows: RouterWindows,
    private readonly isTrustedFrame: FrameGuard,
  ) {
    ipcMain.on(WINDOW_ID_CHANNEL, (event: IpcMainEvent) => {
      const win = this.windows.fromWebContents(event.sender);
      event.returnValue = win && this.isTrustedFrame(event.senderFrame) ? win.id : -1;
    });
  }

  handle<C extends InvokeChannel>(channel: C, handler: InvokeHandler<C>): void {
    if (!isInvokeChannel(channel)) {
      throw new Error(`Unknown IPC channel: ${String(channel)}`);
    }
    if (this.registered.has(channel)) {
      throw new Error(`IPC channel already has a handler: ${channel}`);
    }
    this.registered.add(channel);
    const schema = invokeChannels[channel];
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown) => {
      const sender = this.checkSender(event);
      const parsed = schema.request.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`Invalid request for ${channel}`);
      }
      let response: unknown;
      let failed = false;
      try {
        const result = await handler(parsed.data as Parameters<InvokeHandler<C>>[0], sender);
        response = schema.response.parse(result);
      } catch (error) {
        console.error(`IPC handler failed: ${channel}`, error);
        failed = true;
      }
      // Thrown outside the catch block on purpose: the error that crosses to
      // the renderer must not carry the cause.
      if (failed) throw new Error(`Request failed for ${channel}`);
      return response;
    });
  }

  /**
   * Sends an event to a window. Dropped when the window is gone or its top
   * frame is not showing our renderer. Throws if the payload does not match
   * the channel's schema, which is a bug in the caller.
   */
  send<C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>): void {
    const win = this.windows.get(windowId);
    if (!win || win.webContents.isDestroyed()) return;
    if (!this.isTrustedFrame(win.webContents.mainFrame)) return;
    win.webContents.send(channel, eventChannels[channel].parse(payload));
  }

  private checkSender(event: IpcMainInvokeEvent): IpcSender {
    const win = this.windows.fromWebContents(event.sender);
    if (!win || !this.isTrustedFrame(event.senderFrame)) {
      throw new Error('IPC request from an untrusted frame');
    }
    return { windowId: win.id };
  }
}
