import type { BrowserWindow } from 'electron';
import type { MainRegistry, SerializedTab } from '@boafodesk/contracts';
import type { WindowManager } from './windows';

interface QueuedTab {
  readonly tab: SerializedTab;
  /** Where to send the tab back if the target window closes before it is ready. */
  readonly returnTo: number | null;
}

/** How long a merge waits for each window to send its tabs and close. */
export const MERGE_TIMEOUT_MS = 15_000;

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
  /** Called each time a window's renderer calls window:ready. */
  onReady(listener: (windowId: number) => void): void;
  /**
   * Asks every other window to move its tabs into the target window and
   * close. Resolves once each has closed or MERGE_TIMEOUT_MS passed; failed
   * counts the windows still open then.
   */
  mergeAll(targetWindowId: number): Promise<{ windows: number; failed: number }>;
  /**
   * mergeAll for the app menu, which has no renderer waiting on the result:
   * the outcome goes to the target window as window:mergeDone.
   */
  mergeAllAndReport(targetWindowId: number): Promise<void>;
}

export function registerWindowIpc(registry: MainRegistry, windows: WindowManager): WindowIpc {
  const ready = new Set<number>();
  const queues = new Map<number, QueuedTab[]>();
  const tracked = new WeakSet<BrowserWindow>();
  const orphanListeners = new Set<(tabs: SerializedTab[]) => void>();
  const readyListeners = new Set<(windowId: number) => void>();
  /** window:mergeInto targets for windows whose renderer is not ready yet. */
  const pendingMerges = new Map<number, number>();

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
    const mergeTarget = pendingMerges.get(windowId);
    if (mergeTarget !== undefined) {
      pendingMerges.delete(windowId);
      registry.send(windowId, 'window:mergeInto', { targetWindowId: mergeTarget });
    }
    for (const listener of readyListeners) listener(windowId);
  };

  const mergeOne = (win: BrowserWindow, targetWindowId: number): Promise<boolean> => {
    const windowId = win.id;
    return new Promise((resolve) => {
      const onClosed = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        win.removeListener('closed', onClosed);
        pendingMerges.delete(windowId);
        resolve(false);
      }, MERGE_TIMEOUT_MS);
      win.once('closed', onClosed);
      if (ready.has(windowId)) {
        registry.send(windowId, 'window:mergeInto', { targetWindowId });
      } else {
        pendingMerges.set(windowId, targetWindowId);
      }
    });
  };

  const mergeAll = async (targetWindowId: number): Promise<{ windows: number; failed: number }> => {
    const target = windows.get(targetWindowId);
    if (!target) throw new Error(`No window with id ${targetWindowId}`);
    track(target);
    const others = windows.all().filter((win) => win.id !== targetWindowId);
    for (const win of others) track(win);
    const results = await Promise.all(others.map((win) => mergeOne(win, targetWindowId)));
    const failed = results.filter((closed) => !closed).length;
    return { windows: others.length - failed, failed };
  };

  const mergeAllAndReport = async (targetWindowId: number): Promise<void> => {
    const result = await mergeAll(targetWindowId);
    if (windows.get(targetWindowId)) registry.send(targetWindowId, 'window:mergeDone', result);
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

  registry.handle('window:mergeAll', (_request, sender) => mergeAll(sender.windowId));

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
    onReady(listener) {
      readyListeners.add(listener);
    },
    mergeAll,
    mergeAllAndReport,
  };
}
