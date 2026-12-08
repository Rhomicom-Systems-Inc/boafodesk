import { dialog, screen, type BrowserWindow } from 'electron';
import type { MainRegistry } from '@boafodesk/contracts';
import {
  clampBounds,
  collectBufferIds,
  isValidBufferId,
  type SavedWindow,
  type WorkspaceMain,
} from '@boafodesk/workspace/main';
import type { WindowIpc } from './window-ipc';
import type { WindowManager } from './windows';

/** A window whose renderer crashes this often in a minute is not reloaded again. */
export const MAX_CRASH_RELOADS = 3;
const CRASH_WINDOW_MS = 60_000;
/** How long quitting or closing the last window waits for a renderer to send its last changes. */
const FLUSH_TIMEOUT_MS = 1000;

export interface WindowSessions {
  /** Opens every window saved in the session, or one new window. */
  restoreWindows(): void;
  /** Asks every renderer for its last changes before the stores are flushed on quit. */
  prepareQuit(): Promise<void>;
}

/** Keeps the timestamps of the last minute and says whether another reload is allowed. */
export function allowCrashReload(history: number[], now: number): boolean {
  const recent = history.filter((time) => now - time < CRASH_WINDOW_MS);
  history.splice(0, history.length, ...recent);
  if (recent.length >= MAX_CRASH_RELOADS) return false;
  history.push(now);
  return true;
}

/**
 * Connects BrowserWindows to the workspace session store: window bounds and
 * state, the close prompt for windows with unsaved tabs, hot exit on quit,
 * crash recovery and distraction-free mode.
 */
export function setupWindowSessions(
  registry: MainRegistry,
  windows: WindowManager,
  windowIpc: WindowIpc,
  workspace: WorkspaceMain,
): WindowSessions {
  const { sessions, buffers } = workspace;
  let quitting = false;
  /** Windows the renderer asked to close: no more prompts for them. */
  const closeApproved = new Set<number>();
  /** Windows closed without their renderer's say: their state stays saved for the next start. */
  const keepOnClose = new Set<number>();
  const flushWaiters = new Map<number, () => void>();
  /** Full screen state before distraction-free mode, to return to it afterwards. */
  const fullScreenBefore = new Map<number, boolean>();
  /** Windows restored from a crash-closed entry, until their renderer has asked. */
  const crashedAtStart = new Set<number>();
  /** Last windows waiting for their renderer before they close. */
  const flushingBeforeClose = new Set<number>();

  const recordState = (win: BrowserWindow): void => {
    if (win.isDestroyed()) return;
    const bounds = win.getNormalBounds();
    // Full screen that distraction-free mode turned on is not the user's choice.
    const fullScreen = sessions.get(win.id)?.distractionFree
      ? (fullScreenBefore.get(win.id) ?? false)
      : win.isFullScreen();
    sessions.update(win.id, { bounds, maximized: win.isMaximized(), fullScreen });
  };

  const canAsk = (win: BrowserWindow): boolean =>
    windowIpc.isReady(win.id) && !win.webContents.isCrashed();

  /** Asks the renderer for its last changes. Resolves when it answers or after FLUSH_TIMEOUT_MS. */
  const requestFlush = (win: BrowserWindow): Promise<void> => {
    const windowId = win.id;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, FLUSH_TIMEOUT_MS);
      function done(): void {
        clearTimeout(timer);
        if (flushWaiters.get(windowId) === done) flushWaiters.delete(windowId);
        resolve();
      }
      flushWaiters.get(windowId)?.();
      flushWaiters.set(windowId, done);
      registry.send(windowId, 'window:flush', {});
    });
  };

  /** True when a buffer of a tab the window saved has unsaved changes, rendered or not. */
  const hasDirtyBuffers = (windowId: number): boolean => {
    const tabs = sessions.get(windowId)?.session?.tabs ?? [];
    const ids = collectBufferIds(tabs.map((tab) => tab.state));
    return [...ids].some((id) => isValidBufferId(id) && buffers.get(id)?.dirty === true);
  };

  const isLastWindow = (windowId: number): boolean =>
    windows.all().every((other) => other.id === windowId);

  /** Returns false when the close waits for the renderer. */
  const onClose = (win: BrowserWindow, event: Electron.Event): boolean => {
    const windowId = win.id;
    recordState(win);
    if (quitting || closeApproved.has(windowId)) return true;
    if (isLastWindow(windowId)) {
      // The last window's state is kept for the next start, like on quit, so
      // first collect what the renderer has not sent yet.
      if (!canAsk(win)) return true;
      event.preventDefault();
      if (flushingBeforeClose.has(windowId)) return false;
      flushingBeforeClose.add(windowId);
      void requestFlush(win).then(() => {
        flushingBeforeClose.delete(windowId);
        if (win.isDestroyed()) return;
        closeApproved.add(windowId);
        win.close();
      });
      return false;
    }
    // The renderer's count misses tabs it never rendered, so check their buffers too.
    const dirtyTabs = sessions.get(windowId)?.session?.dirtyTabs ?? 0;
    if (dirtyTabs === 0 && !hasDirtyBuffers(windowId)) return true;
    // The renderer asks the user, with its own translated text, and closes
    // the window with window:close. A renderer that cannot answer would
    // trap the window, so its state is kept for the next start instead.
    if (canAsk(win)) {
      event.preventDefault();
      registry.send(windowId, 'window:confirmClose', {});
      return false;
    }
    keepOnClose.add(windowId);
    return true;
  };

  const onClosed = (windowId: number, lastWindow: boolean): void => {
    flushWaiters.get(windowId)?.();
    fullScreenBefore.delete(windowId);
    crashedAtStart.delete(windowId);
    flushingBeforeClose.delete(windowId);
    const keep = lastWindow || keepOnClose.has(windowId);
    closeApproved.delete(windowId);
    keepOnClose.delete(windowId);
    if (quitting) return;
    if (keep) sessions.keep(windowId);
    else sessions.remove(windowId);
  };

  const track = (win: BrowserWindow): void => {
    const windowId = win.id;
    if (!sessions.get(windowId)) sessions.attach(windowId);
    const record = (): void => recordState(win);
    win.on('resize', record);
    win.on('move', record);
    win.on('maximize', record);
    win.on('unmaximize', record);
    win.on('enter-full-screen', record);
    win.on('leave-full-screen', () => {
      if (sessions.get(windowId)?.distractionFree) {
        sessions.update(windowId, { distractionFree: false });
        fullScreenBefore.delete(windowId);
        registry.send(windowId, 'window:distractionFree', { enabled: false });
      }
      record();
    });
    let lastWindow = false;
    win.on('close', (event) => {
      if (onClose(win, event)) lastWindow = isLastWindow(windowId);
    });
    win.on('closed', () => onClosed(windowId, lastWindow));

    const crashes: number[] = [];
    win.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit' || win.isDestroyed()) return;
      console.error(`[workspace] Window ${windowId} renderer gone:`, details.reason);
      if (allowCrashReload(crashes, Date.now())) {
        // The reloaded page reads its last session snapshot; buffers live in main.
        win.webContents.reload();
        return;
      }
      void dialog
        .showMessageBox(win, {
          type: 'error',
          message: 'This window stopped working several times in a row.',
          detail: 'Your unsaved changes are kept. You can try again or close the window.',
          buttons: ['Reload', 'Close window'],
          defaultId: 0,
          cancelId: 1,
        })
        .then(({ response }) => {
          if (win.isDestroyed()) return;
          if (response === 0) {
            crashes.length = 0;
            win.webContents.reload();
          } else {
            // Its tabs come back as placeholders next time, so the crash does not repeat at start.
            sessions.update(windowId, { crashed: true });
            closeApproved.add(windowId);
            keepOnClose.add(windowId);
            win.close();
          }
        })
        .catch((error: unknown) => console.error('[workspace] Crash dialog failed:', error));
    });
  };

  windows.onCreated(track);

  const create = (saved: SavedWindow): void => {
    const primary = screen.getPrimaryDisplay().workArea;
    const bounds = saved.bounds
      ? clampBounds(
          saved.bounds,
          screen.getAllDisplays().map((d) => d.workArea),
          primary,
        )
      : null;
    const win = windows.create({
      bounds,
      maximized: saved.maximized,
      fullScreen: saved.fullScreen || saved.distractionFree,
    });
    sessions.attach(win.id, { ...saved, bounds });
    if (saved.distractionFree) fullScreenBefore.set(win.id, saved.fullScreen);
    if (saved.crashed) crashedAtStart.add(win.id);
  };

  windowIpc.onOrphaned((tabs) => sessions.addPendingWindow(tabs));

  /** Puts tabs still on their way to a window into the session, so quitting keeps them. */
  const saveQueuedTabs = (): void => {
    for (const { windowId, tabs } of windowIpc.takeQueued()) {
      if (sessions.get(windowId)) sessions.addTabs(windowId, tabs);
      else sessions.addPendingWindow(tabs);
    }
  };

  registry.handle('dialog:message', async (request, sender) => {
    const win = windows.get(sender.windowId);
    if (!win) throw new Error('No window for the dialog');
    const { response } = await dialog.showMessageBox(win, {
      type: request.type,
      message: request.message,
      buttons: request.buttons,
      noLink: true,
      ...(request.detail !== undefined ? { detail: request.detail } : {}),
      ...(request.defaultId !== undefined ? { defaultId: request.defaultId } : {}),
      ...(request.cancelId !== undefined ? { cancelId: request.cancelId } : {}),
    });
    return { response };
  });

  registry.handle('window:close', (_request, sender) => {
    const win = windows.get(sender.windowId);
    if (!win) return;
    closeApproved.add(sender.windowId);
    win.close();
  });

  registry.handle('window:flushed', (_request, sender) => {
    flushWaiters.get(sender.windowId)?.();
  });

  registry.handle('window:getCrashed', (_request, sender) => {
    const crashed = crashedAtStart.has(sender.windowId);
    if (crashed) {
      // Asked once per start: the placeholders are now in the renderer's own session.
      crashedAtStart.delete(sender.windowId);
      sessions.update(sender.windowId, { crashed: false });
    }
    return { crashed };
  });

  registry.handle('window:getDistractionFree', (_request, sender) => ({
    enabled: sessions.get(sender.windowId)?.distractionFree ?? false,
  }));

  registry.handle('window:setDistractionFree', (request, sender) => {
    const win = windows.get(sender.windowId);
    if (!win) return;
    const windowId = sender.windowId;
    if (request.enabled) {
      if (!fullScreenBefore.has(windowId)) fullScreenBefore.set(windowId, win.isFullScreen());
      sessions.update(windowId, {
        distractionFree: true,
        fullScreen: fullScreenBefore.get(windowId) ?? false,
      });
      win.setFullScreen(true);
    } else {
      const before = fullScreenBefore.get(windowId) ?? false;
      fullScreenBefore.delete(windowId);
      // Cleared first so the leave-full-screen handler does not report it back.
      sessions.update(windowId, { distractionFree: false, fullScreen: before });
      win.setFullScreen(before);
    }
  });

  return {
    restoreWindows() {
      const saved = sessions.takePending();
      if (saved.length === 0) {
        windows.create();
        return;
      }
      for (const entry of saved) create(entry);
    },

    async prepareQuit() {
      quitting = true;
      saveQueuedTabs();
      const waits = windows
        .all()
        .filter(canAsk)
        .map((win) => {
          recordState(win);
          return requestFlush(win);
        });
      await Promise.all(waits);
    },
  };
}
