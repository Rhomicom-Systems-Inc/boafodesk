import { join } from 'node:path';
import { app, clipboard, dialog, Menu, protocol } from 'electron';
import { LOCAL_FILE_SCHEME_PRIVILEGES } from '@boafodesk/files/main';
import { RUNNER_SCHEME_PRIVILEGES } from '@boafodesk/speed/main';
import { createSqlDatabase, initStorage } from '@boafodesk/storage/main';
import { PREVIEW_SCHEME, UPDATES_ENABLED_KEY, type MenuCommandId } from '@boafodesk/contracts';
import {
  allowsPreviewNavigation,
  forgetViewerWindow,
  handlePreviewRequest,
  PREVIEW_SCHEME_PRIVILEGES,
  reportBlockedPreviewNavigation,
} from '@boafodesk/viewers/main';
import { createWorkspaceMain } from '@boafodesk/workspace/main';
import { registerClipboardIpc } from './clipboard-ipc';
import { nativeShowMenu, recordingShowMenu, setupContextMenus } from './context-menu';
import { setupNativeAppearance } from './appearance';
import { IpcRouter } from './ipc';
import {
  installMenu,
  menuTargetWindow,
  menuTemplate,
  setupAppMenuPopup,
  type MenuActions,
} from './menu';
import { mainModules } from './modules';
import { isExistingFile, OsFileOpener, pathsFromArgv, secondInstanceDataSchema } from './os-files';
import { MainRegistryImpl } from './registry';
import { createFrameGuard, installSecurity, resolveRendererEntry } from './security';
import { runSmokeTest, SMOKE_FLAG } from './smoke';
import { setupWindowSessions } from './session-windows';
import { setupUpdater } from './updater';
import { registerWindowIpc } from './window-ipc';
import { WindowManager } from './windows';

/**
 * End-to-end tests set BOAFODESK_E2E=1. They cannot click a menu the OS
 * draws, so main keeps each menu for them to pick from instead of showing it.
 */
function contextMenuShow() {
  if (process.env['BOAFODESK_E2E'] !== '1') return nativeShowMenu(Menu);
  const recording = recordingShowMenu();
  (globalThis as Record<string, unknown>)['boafodeskE2eMenus'] = recording.driver;
  return recording.show;
}

const rendererEntry = resolveRendererEntry({
  devUrl: process.env['ELECTRON_RENDERER_URL'],
  isPackaged: app.isPackaged,
  indexHtmlPath: join(__dirname, '../renderer/index.html'),
});
installSecurity(rendererEntry, {
  allows: allowsPreviewNavigation,
  blocked: reportBlockedPreviewNavigation,
});
// One call only: each call replaces the schemes of the one before.
protocol.registerSchemesAsPrivileged([
  LOCAL_FILE_SCHEME_PRIVILEGES,
  RUNNER_SCHEME_PRIVILEGES,
  PREVIEW_SCHEME_PRIVILEGES,
]);

const windows = new WindowManager(rendererEntry);
// A window's preview tokens and binary searches die with its page: when it closes, reloads or crashes.
windows.onCreated((win) => {
  const id = win.id;
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) forgetViewerWindow(id);
  });
  win.webContents.on('render-process-gone', () => forgetViewerWindow(id));
  win.webContents.once('destroyed', () => forgetViewerWindow(id));
});
const router = new IpcRouter(windows, createFrameGuard(rendererEntry));
const registry = new MainRegistryImpl(router);

registry.handle('app:info', () => ({
  name: app.getName(),
  version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  locale: app.getLocale(),
}));

const workspace = createWorkspaceMain({
  userDataDir: app.getPath('userData'),
  settingDefinitions: () => registry.settings,
  windowIds: () => windows.all().map((win) => win.id),
});
const windowIpc = registerWindowIpc(registry, windows);
registerClipboardIpc(registry, clipboard);
const showMenu = contextMenuShow();
setupContextMenus(registry, windows, showMenu);
const windowSessions = setupWindowSessions(registry, windows, windowIpc, workspace);

/** Files the OS asks the app to open, sent to a window once its renderer is ready. */
const osFiles = new OsFileOpener({
  isFile: isExistingFile,
  readyWindow() {
    const ready = windows.all().filter((win) => windowIpc.isReady(win.id));
    return (ready.find((win) => win.isFocused()) ?? ready[0])?.id;
  },
  hasWindow: () => windows.all().length > 0,
  openWindow: () => windowSessions.restoreWindows(),
  deliver(windowId, paths) {
    const recent = registry.service('recentFiles');
    for (const path of paths) recent.notePicked(path);
    registry.send(windowId, 'app:openFiles', { paths: [...paths] });
    const win = windows.get(windowId);
    if (win?.isMinimized()) win.restore();
    win?.focus();
  },
  onError: (error) => console.error('[desktop] Could not open files from the OS:', error),
});
/** Menu commands chosen while no window was open, run once a restored window is ready. */
let commandsForNextWindow: MenuCommandId[] = [];
windowIpc.onReady((windowId) => {
  const commands = commandsForNextWindow;
  commandsForNextWindow = [];
  for (const commandId of commands) registry.send(windowId, 'app:command', { commandId });
  osFiles.flush();
});

let menuActions: MenuActions | null = null;
const rebuildMenu = (): void => {
  if (menuActions) installMenu(process.platform, app.isPackaged, menuActions);
};
setupAppMenuPopup(registry, windows, showMenu, process.platform, () =>
  menuActions ? menuTemplate(process.platform, app.isPackaged, menuActions) : null,
);

/** Opens a recently opened file from the menu, or says it has gone. */
async function openRecentFile(windowId: number | undefined, id: string): Promise<void> {
  const recent = registry.service('recentFiles');
  const entry = recent.list().find((file) => file.id === id);
  const path = await recent.open(id);
  if (path !== null) {
    osFiles.add([path]);
    return;
  }
  const target = windows.get(menuTargetWindow(windowId) ?? -1);
  const options = {
    type: 'warning' as const,
    message: 'This file is no longer on disk',
    detail: `${entry?.path ?? ''}\n\nIt was taken off the recently opened list.`,
  };
  await (target ? dialog.showMessageBox(target, options) : dialog.showMessageBox(options));
}

const launchPaths = process.argv.includes(SMOKE_FLAG)
  ? []
  : pathsFromArgv(process.argv, { defaultApp: process.defaultApp === true, cwd: process.cwd() });

if (process.argv.includes(SMOKE_FLAG)) {
  void runSmokeTest();
} else if (!app.requestSingleInstanceLock({ paths: launchPaths })) {
  app.quit();
} else {
  osFiles.add(launchPaths);
  app.on('will-finish-launching', () => {
    app.on('open-file', (event, path) => {
      event.preventDefault();
      osFiles.add([path]);
    });
  });
  app.on('second-instance', (_event, _argv, _workingDirectory, additionalData) => {
    const data = secondInstanceDataSchema.safeParse(additionalData);
    if (data.success) osFiles.add(data.data.paths);
    const [first] = windows.all();
    if (first) {
      if (first.isMinimized()) first.restore();
      first.focus();
    }
  });

  void app.whenReady().then(async () => {
    let recentReady = false;
    menuActions = {
      mergeAllWindows(windowId) {
        const target = menuTargetWindow(windowId);
        if (target === undefined) return;
        windowIpc.mergeAllAndReport(target).catch((error: unknown) => {
          console.error('[desktop] Could not merge windows:', error);
        });
      },
      runCommand(windowId, commandId) {
        const target = menuTargetWindow(windowId);
        if (target !== undefined) {
          registry.send(target, 'app:command', { commandId });
          return;
        }
        // macOS keeps running with no window: open the saved ones, then run the command.
        commandsForNextWindow.push(commandId);
        windowSessions.restoreWindows();
      },
      recentFiles: () => (recentReady ? registry.service('recentFiles').list() : []),
      openRecent(windowId, id) {
        openRecentFile(windowId, id).catch((error: unknown) => {
          console.error('[desktop] Could not open a recent file:', error);
        });
      },
      clearRecent: () => registry.service('recentFiles').clear(),
      hasWindow: () => windows.all().length > 0,
    };
    rebuildMenu();
    if (process.platform === 'darwin') {
      // macOS File menu shortcuts work only while no window is open (menu.ts).
      app.on('browser-window-created', (_event, win) => {
        rebuildMenu();
        win.once('closed', () => setImmediate(rebuildMenu));
      });
    }
    await registry.registerAll([workspace.module, ...mainModules]);
    protocol.handle(PREVIEW_SCHEME, handlePreviewRequest);
    const storage = initStorage(
      registry,
      join(app.getPath('userData'), 'boafodesk.db'),
      (message) => {
        dialog.showErrorBox('Boafodesk cannot start', message);
        app.quit();
      },
    );
    if (!storage) return;
    registry.provide('database', createSqlDatabase(storage.db));
    await registry.ready();
    const recent = registry.service('recentFiles');
    recentReady = true;
    const syncRecent = (): void => {
      rebuildMenu();
      // The OS list (Dock menu, jump list) follows ours, oldest added first.
      if (process.platform === 'linux') return;
      app.clearRecentDocuments();
      for (const file of [...recent.list()].reverse()) app.addRecentDocument(file.path);
    };
    recent.onChange(syncRecent);
    syncRecent();
    const appearance = setupNativeAppearance(registry, workspace.settings, windows);
    windows.setBackgroundColor(() => appearance.backgroundColor());
    windows.setTitleBarOverlay(() => appearance.titleBarOverlay());
    const updater = setupUpdater(registry, windows, {
      isEnabled: () => workspace.settings.get<boolean>(UPDATES_ENABLED_KEY),
    });
    windowSessions.restoreWindows();
    osFiles.start();
    const [first] = windows.all();
    if (first) first.once('show', () => updater.start());
    else updater.start();
    app.on('activate', () => {
      if (windows.all().length === 0) windowSessions.restoreWindows();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  let shuttingDown = false;
  app.on('before-quit', (event) => {
    if (shuttingDown) return;
    shuttingDown = true;
    event.preventDefault();
    // Renderers send their last edits first, then the stores write their files.
    void windowSessions
      .prepareQuit()
      .then(() => registry.shutdown())
      .finally(() => app.quit());
  });
}

export { windows, registry };
