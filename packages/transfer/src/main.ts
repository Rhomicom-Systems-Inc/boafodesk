import { app, BrowserWindow, dialog, type OpenDialogOptions } from 'electron';
import type { MainModule, MainRegistry } from '@boafodesk/contracts';
import { registerTransferMain } from './main/transfer-main';

function registerTransfer(registry: MainRegistry): void {
  registerTransferMain(registry, {
    userData: app.getPath('userData'),
    windowIds: () => BrowserWindow.getAllWindows().map((win) => win.id),
    async pickFolder(windowId, defaultPath) {
      const win = BrowserWindow.fromId(windowId);
      const options: OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        ...(defaultPath !== undefined ? { defaultPath } : {}),
      };
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    onWindowClosed(listener) {
      // A tab moving between windows attaches from the target window. If the
      // source window closes first, its connections wait a short time for that.
      app.on('browser-window-created', (_event, win) => {
        const windowId = win.id;
        win.once('closed', () => listener(windowId));
      });
    },
  });
}

/** FTP sites, the transfer:* and ftp:* handlers, and remote file editing. */
export const mainModule: MainModule = {
  id: 'transfer',
  register: registerTransfer,
};
