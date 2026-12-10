import { join } from 'node:path';
import { app, dialog, Menu, protocol } from 'electron';
import { LOCAL_FILE_SCHEME_PRIVILEGES } from '@boafodesk/files/main';
import { RUNNER_SCHEME_PRIVILEGES } from '@boafodesk/speed/main';
import { createSqlDatabase, initStorage } from '@boafodesk/storage/main';
import { UPDATES_ENABLED_KEY } from '@boafodesk/contracts';
import { createWorkspaceMain } from '@boafodesk/workspace/main';
import { nativeShowMenu, recordingShowMenu, setupContextMenus } from './context-menu';
import { setupNativeAppearance } from './appearance';
import { IpcRouter } from './ipc';
import { installMenu, menuTargetWindow } from './menu';
import { mainModules } from './modules';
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
installSecurity(rendererEntry);
// One call only: each call replaces the schemes of the one before.
protocol.registerSchemesAsPrivileged([LOCAL_FILE_SCHEME_PRIVILEGES, RUNNER_SCHEME_PRIVILEGES]);

const windows = new WindowManager(rendererEntry);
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
setupContextMenus(registry, windows, contextMenuShow());
const windowSessions = setupWindowSessions(registry, windows, windowIpc, workspace);

if (process.argv.includes(SMOKE_FLAG)) {
  void runSmokeTest();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [first] = windows.all();
    if (first) {
      if (first.isMinimized()) first.restore();
      first.focus();
    }
  });

  void app.whenReady().then(async () => {
    installMenu(process.platform, app.isPackaged, {
      mergeAllWindows(windowId) {
        const target = menuTargetWindow(windowId);
        if (target === undefined) return;
        windowIpc.mergeAllAndReport(target).catch((error: unknown) => {
          console.error('[desktop] Could not merge windows:', error);
        });
      },
      runCommand(windowId, commandId) {
        const target = menuTargetWindow(windowId);
        // macOS keeps running with no window: open the saved ones instead.
        if (target === undefined) windowSessions.restoreWindows();
        else registry.send(target, 'app:command', { commandId });
      },
    });
    await registry.registerAll([workspace.module, ...mainModules]);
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
    const appearance = setupNativeAppearance(registry, workspace.settings, windows);
    windows.setBackgroundColor(() => appearance.backgroundColor());
    windows.setTitleBarOverlay(() => appearance.titleBarOverlay());
    const updater = setupUpdater(registry, windows, {
      isEnabled: () => workspace.settings.get<boolean>(UPDATES_ENABLED_KEY),
    });
    windowSessions.restoreWindows();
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
