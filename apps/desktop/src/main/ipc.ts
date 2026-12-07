import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebFrameMain } from 'electron';
import {
  eventChannels,
  invokeChannels,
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

export class IpcRouter {
  private readonly registered = new Set<InvokeChannel>();

  constructor(
    private readonly windows: WindowManager,
    private readonly isTrustedFrame: FrameGuard,
  ) {
    ipcMain.on(WINDOW_ID_CHANNEL, (event: IpcMainEvent) => {
      const win = this.windows.fromWebContents(event.sender);
      event.returnValue = win && this.isTrustedFrame(event.senderFrame) ? win.id : -1;
    });
  }

  handle<C extends InvokeChannel>(channel: C, handler: InvokeHandler<C>): void {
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
      const result = await handler(parsed.data as Parameters<InvokeHandler<C>>[0], sender);
      return schema.response.parse(result);
    });
  }

  send<C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>): void {
    const win = this.windows.get(windowId);
    if (!win) return;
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
