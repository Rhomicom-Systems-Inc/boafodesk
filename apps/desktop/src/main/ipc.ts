import {
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type WebFrameMain,
} from 'electron';
import {
  eventChannels,
  invokeChannels,
  ipcFailureMessage,
  ipcInvalidMessage,
  isInvokeChannel,
  isUserFacingError,
  portChannels,
  type EventChannel,
  type MainMessagePort,
  type PortChannel,
  type PortPayload,
  type EventPayload,
  type InvokeChannel,
  type InvokeHandler,
  type IpcSender,
} from '@boafodesk/contracts';
import type { WindowManager } from './windows';

/** Internal channel the preload uses once, synchronously, to learn its window id. */
export const WINDOW_ID_CHANNEL = 'kd:window-id';

/** Internal channel that carries a MessagePort to the preload, which hands it to the page. */
export const PORT_CHANNEL = 'kd:port';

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
 * A renderer sees one of three fixed error messages, or the message of a
 * UserFacingError, which is written for the user. Any other cause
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
        throw new Error(ipcInvalidMessage(channel));
      }
      let response: unknown;
      let failure: string | null = null;
      try {
        const result = await handler(parsed.data as Parameters<InvokeHandler<C>>[0], sender);
        response = schema.response.parse(result);
      } catch (error) {
        if (isUserFacingError(error)) {
          failure = error.message;
        } else {
          console.error(`IPC handler failed: ${channel}`, error);
          failure = ipcFailureMessage(channel);
        }
      }
      // Thrown outside the catch block on purpose: the error that crosses to
      // the renderer must not carry the cause.
      if (failure !== null) throw new Error(failure);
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

  /**
   * Sends a MessagePort to a window's main frame. Closes the port and returns
   * false when the window is gone or its top frame is not our renderer.
   * Throws if the payload does not match the channel's schema.
   */
  sendPort<C extends PortChannel>(
    windowId: number,
    channel: C,
    payload: PortPayload<C>,
    port: MainMessagePort,
  ): boolean {
    const checked = portChannels[channel].parse(payload);
    const win = this.windows.get(windowId);
    if (!win || win.webContents.isDestroyed() || !this.isTrustedFrame(win.webContents.mainFrame)) {
      port.close();
      return false;
    }
    // MainMessagePort is the contracts package's opaque name for MessagePortMain.
    win.webContents.postMessage(PORT_CHANNEL, { channel, payload: checked }, [
      port as MessagePortMain,
    ]);
    return true;
  }

  private checkSender(event: IpcMainInvokeEvent): IpcSender {
    const win = this.windows.fromWebContents(event.sender);
    if (!win || !this.isTrustedFrame(event.senderFrame)) {
      throw new Error('IPC request from an untrusted frame');
    }
    return { windowId: win.id };
  }
}
