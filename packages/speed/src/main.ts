import { join } from 'node:path';
import { app, BrowserWindow, dialog, powerMonitor, type SaveDialogOptions } from 'electron';
import type { MainModule, MainRegistry } from '@kentedesk/contracts';
import { NetHostClient } from './main/net-host-client';
import { createRunnerWindow } from './main/runner-window';
import { registerSpeedMain } from './main/speed-main';

export { RUNNER_SCHEME_PRIVILEGES } from './main/runner-window';

function registerSpeed(registry: MainRegistry): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  const netHostPath = join(__dirname, 'net-host.js');
  registerSpeedMain(registry, {
    createRunner: () =>
      createRunnerWindow({
        page:
          devUrl && !app.isPackaged
            ? { kind: 'url', url: new URL('speed-runner.html', devUrl).href }
            : { kind: 'file', path: join(__dirname, '../renderer/speed-runner.html') },
        preloadPath: join(__dirname, '../preload/speed-runner.js'),
      }),
    createNetHost: (onSamples) => new NetHostClient(netHostPath, onSamples),
    windowIds: () => BrowserWindow.getAllWindows().map((win) => win.id),
    onWindowClosed(listener) {
      app.on('browser-window-created', (_event, win) => {
        const windowId = win.id;
        win.once('closed', () => listener(windowId));
      });
    },
    async saveCsvPath(windowId, defaultName) {
      const win = BrowserWindow.fromId(windowId);
      const options: SaveDialogOptions = {
        defaultPath: join(app.getPath('downloads'), defaultName),
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      };
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    isOnBatteryPower: () => powerMonitor.isOnBatteryPower(),
  });
}

/** Speed tests, live throughput, the scheduler, networks and history. */
export const mainModule: MainModule = {
  id: 'speed',
  register: registerSpeed,
};
