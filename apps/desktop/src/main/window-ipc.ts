import type { BrowserWindow } from 'electron';
import type { MainRegistry, SerializedTab } from '@kentedesk/contracts';
import type { WindowManager } from './windows';

interface QueuedTab {
  readonly tab: SerializedTab;
  /** Where to send the tab back if the target window closes before it is ready. */
  readonly returnTo: number | null;
}

/**
 * Window and tab-move channels. A tab sent to a window is delivered with
 * tab:adopt only once that window's renderer is ready to receive it. The
 * renderer calls window:ready after it subscribes to tab:adopt. Until then
 * tabs wait in a queue.
 */
export interface WindowIpc {
  /** True once the window's renderer has called window:ready since it last loaded. */
  isReady(windowId: number): boolean;
  /** Removes and returns every tab still waiting for its window, grouped by that window. */
  takeQueued(): { windowId: number; tabs: SerializedTab[] }[];
  /**
   * Called with tabs whose window closed before it was ready while no other
   * window is open to take them, so they can be saved for the next start.
   */
  onOrphaned(listener: (tabs: SerializedTab[]) => void): void;
}

export function registerWindowIpc(registry: MainRegistry, windows: WindowManager): WindowIpc {
  const ready = new Set<number>();
  const queues = new Map<number, QueuedTab[]>();
  const tracked = new WeakSet<BrowserWindow>();
  const orphanListeners = new Set<(tabs: SerializedTab[]) => void>();

  const track = (win: BrowserWindow): void => {
    if (tracked.has(win)) return;
    tracked.add(win);
    const windowId = win.id;
    // A reload or crash recovery loads a fresh renderer that must announce itself again.
    win.webContents.on('did-start-loading', () => ready.delete(windowId));
    win.once('closed', () => {
      ready.delete(windowId);
      const queued = queues.get(windowId) ?? [];
      queues.delete(windowId);
      // Never drop a tab: send it back, or to any window still open, or hand it on to be saved.
      const orphans: SerializedTab[] = [];
      for (const item of queued) {
        const back = item.returnTo !== null ? windows.get(item.returnTo) : undefined;
        const home = back ?? windows.all().find((other) => other.id !== windowId);
        if (home) deliver(home.id, { tab: item.tab, returnTo: null });
        else orphans.push(item.tab);
      }
      if (orphans.length > 0) {
        for (const listener of orphanListeners) listener(orphans);
      }
    });
  };

  const deliver = (windowId: number, item: QueuedTab): void => {
    if (ready.has(windowId)) {
      registry.send(windowId, 'tab:adopt', { tab: item.tab });
      return;
    }
    const queue = queues.get(windowId) ?? [];
    queue.push(item);
    queues.set(windowId, queue);
  };

  const markReady = (windowId: number): void => {
    const win = windows.get(windowId);
    if (!win) return;
    track(win);
    ready.add(windowId);
    const queued = queues.get(windowId) ?? [];
    queues.delete(windowId);
    for (const item of queued) registry.send(windowId, 'tab:adopt', { tab: item.tab });
  };

  const createWindow = (): BrowserWindow => {
    const win = windows.create();
    track(win);
    return win;
  };

  registry.handle('window:create', (request) => {
    const win = createWindow();
    for (const tab of request.tabs ?? []) deliver(win.id, { tab, returnTo: null });
    return { windowId: win.id };
  });

  registry.handle('window:ready', (_request, sender) => {
    markReady(sender.windowId);
  });

  registry.handle('window:list', () => {
    return windows.all().map((win) => ({ windowId: win.id, title: win.getTitle() }));
  });

  registry.handle('tab:transfer', (request, sender) => {
    const { tab, targetWindowId } = request;
    if (targetWindowId === undefined) {
      const win = createWindow();
      deliver(win.id, { tab, returnTo: sender.windowId });
      return { windowId: win.id };
    }
    if (targetWindowId === sender.windowId) {
      throw new Error('The tab is already in that window');
    }
    const target = windows.get(targetWindowId);
    if (!target) throw new Error(`No window with id ${targetWindowId}`);
    track(target);
    deliver(targetWindowId, { tab, returnTo: sender.windowId });
    if (target.isMinimized()) target.restore();
    target.focus();
    return { windowId: targetWindowId };
  });

  return {
    isReady: (windowId) => ready.has(windowId),
    takeQueued() {
      const all = [...queues].map(([windowId, items]) => ({
        windowId,
        tabs: items.map((item) => item.tab),
      }));
      queues.clear();
      return all;
    },
    onOrphaned(listener) {
      orphanListeners.add(listener);
    },
  };
}
