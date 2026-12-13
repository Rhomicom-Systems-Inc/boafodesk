import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import type { MainRegistry, SerializedTab } from '@boafodesk/contracts';
import type { WindowIpc } from './window-ipc';
import type { WindowManager } from './windows';

/** The parts of BrowserWindow that the window modules use, driven by tests. */
export class FakeWindow extends EventEmitter {
  static nextId = 1;
  readonly id = FakeWindow.nextId++;
  readonly webContents = Object.assign(new EventEmitter(), {
    crashed: false,
    reloads: 0,
    isCrashed(): boolean {
      return this.crashed;
    },
    reload(): void {
      this.reloads += 1;
    },
  });
  destroyed = false;
  fullScreen = false;
  minimized = false;
  bounds = { x: 10, y: 20, width: 800, height: 600 };

  isDestroyed(): boolean {
    return this.destroyed;
  }
  getNormalBounds() {
    return this.bounds;
  }
  isMaximized(): boolean {
    return false;
  }
  isFullScreen(): boolean {
    return this.fullScreen;
  }
  setFullScreen(value: boolean): void {
    if (value === this.fullScreen) return;
    this.fullScreen = value;
    this.emit(value ? 'enter-full-screen' : 'leave-full-screen');
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  restore(): void {
    this.minimized = false;
  }
  focus(): void {}
  getTitle(): string {
    return `Window ${this.id}`;
  }
  /** Emits close; closes for real unless a listener prevented it. */
  close(): void {
    let prevented = false;
    this.emit('close', { preventDefault: () => (prevented = true) });
    if (prevented) return;
    this.destroyed = true;
    this.emit('closed');
  }
}

export class FakeWindows {
  readonly windows = new Map<number, FakeWindow>();
  private readonly listeners: ((win: BrowserWindow) => void)[] = [];

  create(): BrowserWindow {
    const win = new FakeWindow();
    this.windows.set(win.id, win);
    win.on('closed', () => this.windows.delete(win.id));
    for (const listener of this.listeners) listener(win as unknown as BrowserWindow);
    return win as unknown as BrowserWindow;
  }
  onCreated(listener: (win: BrowserWindow) => void): void {
    this.listeners.push(listener);
  }
  get(windowId: number): BrowserWindow | undefined {
    const win = this.windows.get(windowId);
    return win && !win.destroyed ? (win as unknown as BrowserWindow) : undefined;
  }
  all(): BrowserWindow[] {
    return [...this.windows.values()].filter((w) => !w.destroyed) as unknown as BrowserWindow[];
  }
  asManager(): WindowManager {
    return this as unknown as WindowManager;
  }
}

type Handler = (request: unknown, sender: { windowId: number }) => unknown;

export class FakeRegistry {
  readonly handlers = new Map<string, Handler>();
  readonly sent: { windowId: number; channel: string; payload: unknown }[] = [];
  /** Called after each send, so tests can answer a message. */
  onSend: ((windowId: number, channel: string, payload: unknown) => void) | null = null;

  handle(channel: string, handler: Handler): void {
    this.handlers.set(channel, handler);
  }
  send(windowId: number, channel: string, payload: unknown): void {
    this.sent.push({ windowId, channel, payload });
    this.onSend?.(windowId, channel, payload);
  }
  invoke(channel: string, windowId: number, request?: unknown): unknown {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return handler(request, { windowId });
  }
  sentTo(windowId: number, channel: string): unknown[] {
    return this.sent
      .filter((m) => m.windowId === windowId && m.channel === channel)
      .map((m) => m.payload);
  }
  asRegistry(): MainRegistry {
    return this as unknown as MainRegistry;
  }
}

export class FakeWindowIpc implements WindowIpc {
  readonly ready = new Set<number>();
  queued: { windowId: number; tabs: SerializedTab[] }[] = [];
  orphanListener: ((tabs: SerializedTab[]) => void) | null = null;

  isReady(windowId: number): boolean {
    return this.ready.has(windowId);
  }
  takeQueued(): { windowId: number; tabs: SerializedTab[] }[] {
    const all = this.queued;
    this.queued = [];
    return all;
  }
  onOrphaned(listener: (tabs: SerializedTab[]) => void): void {
    this.orphanListener = listener;
  }
  onReady(): void {}
  mergeAll(): Promise<{ windows: number; failed: number }> {
    return Promise.resolve({ windows: 0, failed: 0 });
  }
  mergeAllAndReport(): Promise<void> {
    return Promise.resolve();
  }
}

export const textTab = (id: string, bufferId: string): SerializedTab => ({
  id,
  kind: 'text',
  title: id,
  state: { bufferId },
});
