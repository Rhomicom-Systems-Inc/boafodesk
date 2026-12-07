import { join } from 'node:path';
import { app, dialog } from 'electron';
import { initStorage } from '@kentedesk/storage/main';
import { IpcRouter } from './ipc';
import { mainModules } from './modules';
import { MainRegistryImpl } from './registry';
import { createFrameGuard, installSecurity, resolveRendererEntry } from './security';
import { runSmokeTest, SMOKE_FLAG } from './smoke';
import { setupUpdater } from './updater';
import { registerWindowIpc } from './window-ipc';
import { WindowManager } from './windows';

const rendererEntry = resolveRendererEntry({
  devUrl: process.env['ELECTRON_RENDERER_URL'],
  isPackaged: app.isPackaged,
  indexHtmlPath: join(__dirname, '../renderer/index.html'),
});
installSecurity(rendererEntry);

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

registerWindowIpc(registry, windows);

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
    await registry.registerAll(mainModules);
    const storage = initStorage(
      registry,
      join(app.getPath('userData'), 'kentedesk.db'),
      (message) => {
        dialog.showErrorBox('Kentedesk cannot start', message);
        app.quit();
      },
    );
    if (!storage) return;
    const updater = setupUpdater(registry, windows);
    windows.create().once('show', () => updater.start());
    app.on('activate', () => {
      if (windows.all().length === 0) windows.create();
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
    void registry.shutdown().finally(() => app.quit());
  });
}

export { windows, registry };
