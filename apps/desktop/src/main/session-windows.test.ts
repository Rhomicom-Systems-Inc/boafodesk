import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BufferStore,
  emptyWindow,
  SessionStore,
  type SavedWindow,
  type WorkspaceMain,
} from '@boafodesk/workspace/main';

const mocks = vi.hoisted(() => {
  const area = { x: 0, y: 0, width: 1600, height: 1000 };
  return {
    dialog: { showMessageBox: vi.fn() },
    screen: {
      getPrimaryDisplay: () => ({ workArea: area }),
      getAllDisplays: () => [{ workArea: area }],
    },
  };
});
vi.mock('electron', () => ({ dialog: mocks.dialog, screen: mocks.screen }));

import { allowCrashReload, MAX_CRASH_RELOADS, setupWindowSessions } from './session-windows';
import {
  FakeRegistry,
  FakeWindowIpc,
  FakeWindows,
  textTab,
  type FakeWindow,
} from './window-test-fakes';

describe('allowCrashReload', () => {
  it('allows three reloads a minute, then refuses', () => {
    const history: number[] = [];
    for (let i = 0; i < MAX_CRASH_RELOADS; i += 1) {
      expect(allowCrashReload(history, 1000 + i)).toBe(true);
    }
    expect(allowCrashReload(history, 2000)).toBe(false);
    expect(history).toHaveLength(MAX_CRASH_RELOADS);
  });

  it('forgets crashes older than a minute', () => {
    const history = [0, 10, 20];
    expect(allowCrashReload(history, 60_015)).toBe(true);
    expect(history).toEqual([20, 60_015]);
  });
});

/** Puts a window into the store's saved-but-not-open list, as a last run would. */
function savePending(sessions: SessionStore, saved: SavedWindow): void {
  sessions.attach(-1, saved);
  sessions.keep(-1);
}

function setup() {
  const registry = new FakeRegistry();
  const windows = new FakeWindows();
  const ipc = new FakeWindowIpc();
  const sessions = new SessionStore({ file: '/nonexistent/session.json', delayMs: 60_000 });
  const buffers = new BufferStore();
  const workspace = { sessions, buffers } as unknown as WorkspaceMain;
  const result = setupWindowSessions(registry.asRegistry(), windows.asManager(), ipc, workspace);
  const open = (): FakeWindow => {
    const win = windows.create() as unknown as FakeWindow;
    ipc.ready.add(win.id);
    return win;
  };
  return { registry, windows, ipc, sessions, buffers, open, ...result };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('setupWindowSessions', () => {
  it('flushes the last window before it closes and keeps its state', async () => {
    const { registry, sessions, open } = setup();
    const win = open();
    win.close();
    expect(win.destroyed).toBe(false);
    expect(registry.sentTo(win.id, 'window:flush')).toHaveLength(1);
    sessions.updateSession(win.id, {
      layout: null,
      tabs: [textTab('a', 'buf-a')],
      activeTabId: null,
      sidebarView: null,
      dirtyTabs: 1,
    });
    registry.invoke('window:flushed', win.id);
    await Promise.resolve();
    expect(win.destroyed).toBe(true);
    expect(sessions.takePending()[0]?.session?.tabs.map((t) => t.id)).toEqual(['a']);
  });

  it('closes the last window after the timeout when the renderer does not answer', async () => {
    vi.useFakeTimers();
    const { open } = setup();
    const win = open();
    win.close();
    expect(win.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(win.destroyed).toBe(true);
  });

  it('asks before closing a window whose unrendered tab has a dirty buffer', () => {
    const { registry, sessions, buffers, open } = setup();
    open();
    const win = open();
    sessions.updateSession(win.id, {
      layout: null,
      tabs: [textTab('a', 'buf-a')],
      activeTabId: null,
      sidebarView: null,
      dirtyTabs: 0,
    });
    buffers.set('buf-a', 'text', true);
    win.close();
    expect(win.destroyed).toBe(false);
    expect(registry.sentTo(win.id, 'window:confirmClose')).toHaveLength(1);
    buffers.set('buf-a', 'text', false);
    win.close();
    expect(win.destroyed).toBe(true);
  });

  it('saves tabs still on their way to a window on quit', async () => {
    vi.useFakeTimers();
    const { ipc, sessions, open, prepareQuit } = setup();
    const target = open();
    ipc.queued = [
      { windowId: target.id, tabs: [textTab('moved', 'buf-m')] },
      { windowId: 999, tabs: [textTab('lost', 'buf-l')] },
    ];
    const quit = prepareQuit();
    await vi.advanceTimersByTimeAsync(1000);
    await quit;
    expect(sessions.get(target.id)?.session?.tabs.map((t) => t.id)).toEqual(['moved']);
    expect([...sessions.referencedBufferIds()].sort()).toEqual(['buf-l', 'buf-m']);
  });

  it('saves orphaned tabs as a window for the next start', () => {
    const { ipc, sessions } = setup();
    ipc.orphanListener?.([textTab('x', 'buf-x')]);
    expect(sessions.takePending()[0]?.session?.tabs.map((t) => t.id)).toEqual(['x']);
  });

  it('does not save full screen that distraction-free mode turned on', () => {
    const { registry, sessions, open } = setup();
    const win = open();
    registry.invoke('window:setDistractionFree', win.id, { enabled: true });
    expect(win.fullScreen).toBe(true);
    win.emit('resize');
    expect(sessions.get(win.id)).toMatchObject({ distractionFree: true, fullScreen: false });
    registry.invoke('window:setDistractionFree', win.id, { enabled: false });
    expect(win.fullScreen).toBe(false);
    expect(sessions.get(win.id)).toMatchObject({ distractionFree: false, fullScreen: false });
  });

  it('restores distraction-free mode and returns to the saved full screen state', () => {
    const { registry, sessions, windows, restoreWindows } = setup();
    savePending(sessions, { ...emptyWindow(), distractionFree: true, fullScreen: false });
    restoreWindows();
    const win = [...windows.windows.values()][0]!;
    win.setFullScreen(true);
    registry.invoke('window:setDistractionFree', win.id, { enabled: false });
    expect(win.fullScreen).toBe(false);
  });

  it('marks a window closed from the crash dialog and reports it once at the next start', async () => {
    mocks.dialog.showMessageBox.mockResolvedValue({ response: 1 });
    const first = setup();
    first.open();
    const win = first.open();
    for (let i = 0; i <= MAX_CRASH_RELOADS; i += 1) {
      win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    }
    await vi.waitFor(() => expect(win.destroyed).toBe(true));
    const [saved] = first.sessions.takePending();
    expect(saved?.crashed).toBe(true);

    const second = setup();
    savePending(second.sessions, saved!);
    second.restoreWindows();
    const restored = [...second.windows.windows.values()][0]!;
    expect(second.registry.invoke('window:getCrashed', restored.id)).toEqual({ crashed: true });
    expect(second.registry.invoke('window:getCrashed', restored.id)).toEqual({ crashed: false });
    expect(second.sessions.get(restored.id)?.crashed).toBe(false);
  });
});
