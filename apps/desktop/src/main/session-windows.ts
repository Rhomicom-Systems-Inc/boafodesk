import { dialog, screen, type BrowserWindow } from 'electron';
import type { MainRegistry } from '@kentedesk/contracts';
import { clampBounds, type SavedWindow, type WorkspaceMain } from '@kentedesk/workspace/main';
import type { WindowIpc } from './window-ipc';
import type { WindowManager } from './windows';

/** A window whose renderer crashes this often in a minute is not reloaded again. */
export const MAX_CRASH_RELOADS = 3;
const CRASH_WINDOW_MS = 60_000;
/** How long quitting waits for each renderer to send its last changes. */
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
  const { sessions } = workspace;
  let quitting = false;
  /** Windows the renderer asked to close: no more prompts for them. */
  const closeApproved = new Set<number>();
  /** Windows closed without their renderer's say: their state stays saved for the next start. */
  const keepOnClose = new Set<number>();
  const flushWaiters = new Map<number, () => void>();
  /** Full screen state before distraction-free mode, to return to it afterwards. */
  const fullScreenBefore = new Map<number, boolean>();

  const recordState = (win: BrowserWindow): void => {
    if (win.isDestroyed()) return;
    const bounds = win.getNormalBounds();
    sessions.update(win.id, {
      bounds,
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
    });
  };

  const isLastWindow = (windowId: number): boolean =>
    windows.all().every((other) => other.id === windowId);

  /** Returns false when the close waits for the renderer. */
  const onClose = (win: BrowserWindow, event: Electron.Event): boolean => {
    const windowId = win.id;
    recordState(win);
    if (quitting || closeApproved.has(windowId) || isLastWindow(windowId)) return true;
    const dirtyTabs = sessions.get(windowId)?.session?.dirtyTabs ?? 0;
    if (dirtyTabs === 0) return true;
    // The renderer asks the user, with its own translated text, and closes
    // the window with window:close. A renderer that cannot answer would
    // trap the window, so its state is kept for the next start instead.
    if (windowIpc.isReady(windowId) && !win.webContents.isCrashed()) {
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
      record();
      if (sessions.get(windowId)?.distractionFree) {
        sessions.update(windowId, { distractionFree: false });
        fullScreenBefore.delete(windowId);
        registry.send(windowId, 'window:distractionFree', { enabled: false });
      }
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

  registry.handle('window:getDistractionFree', (_request, sender) => ({
    enabled: sessions.get(sender.windowId)?.distractionFree ?? false,
  }));

  registry.handle('window:setDistractionFree', (request, sender) => {
    const win = windows.get(sender.windowId);
    if (!win) return;
    const windowId = sender.windowId;
    if (request.enabled) {
      if (!fullScreenBefore.has(windowId)) fullScreenBefore.set(windowId, win.isFullScreen());
      sessions.update(windowId, { distractionFree: true });
      win.setFullScreen(true);
    } else {
      const before = fullScreenBefore.get(windowId) ?? false;
      fullScreenBefore.delete(windowId);
      // Cleared first so the leave-full-screen handler does not report it back.
      sessions.update(windowId, { distractionFree: false });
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
      const waits = windows
        .all()
        .filter((win) => windowIpc.isReady(win.id) && !win.webContents.isCrashed())
        .map((win) => {
          recordState(win);
          return new Promise<void>((resolve) => {
            const timer = setTimeout(done, FLUSH_TIMEOUT_MS);
            function done(): void {
              clearTimeout(timer);
              flushWaiters.delete(win.id);
              resolve();
            }
            flushWaiters.set(win.id, done);
            registry.send(win.id, 'window:flush', {});
          });
        });
      await Promise.all(waits);
    },
  };
}
