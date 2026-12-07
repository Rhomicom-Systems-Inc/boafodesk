import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import type { IpcSender, MainModule } from '@kentedesk/contracts';
import { EXPORT_EXTENSION } from './formats';
import { SecretStoreError, VaultSecretStore } from './store';

export { VaultSecretStore } from './store';

const EXPORT_FILTERS = [{ name: 'Kentedesk secrets', extensions: [EXPORT_EXTENSION] }];

function senderWindow(sender: IpcSender): BrowserWindow | null {
  return BrowserWindow.fromId(sender.windowId);
}

export const mainModule: MainModule = {
  id: 'vault',
  async register(registry) {
    const store = await VaultSecretStore.open({
      folder: app.getPath('userData'),
      os: safeStorage,
      platform: process.platform,
      onStatusChange: (status) => {
        for (const win of BrowserWindow.getAllWindows()) {
          registry.send(win.id, 'vault:changed', status);
        }
      },
    });
    registry.provide('secrets', store);

    const requireAvailable = (): void => {
      if (!store.available()) {
        throw new SecretStoreError(
          store.status().locked ? 'The vault is locked' : 'No secret store is available',
        );
      }
    };

    registry.handle('vault:status', () => store.status());

    registry.handle('vault:create', (request) => store.createVault(request.password));

    registry.handle('vault:unlock', async (request) => ({
      ok: await store.unlock(request.password),
      status: store.status(),
    }));

    registry.handle('vault:lock', () => store.lock());

    registry.handle('vault:changePassword', async (request) => ({
      ok: await store.changePassword(request.oldPassword, request.newPassword),
    }));

    registry.handle('vault:export', async (request, sender) => {
      requireAvailable();
      const options: Electron.SaveDialogOptions = {
        defaultPath: `kentedesk-secrets.${EXPORT_EXTENSION}`,
        filters: EXPORT_FILTERS,
      };
      const win = senderWindow(sender);
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || result.filePath === undefined || result.filePath === '') {
        return { path: null };
      }
      await store.exportTo(result.filePath, request.passphrase);
      return { path: result.filePath };
    });

    registry.handle('vault:import', async (request, sender) => {
      requireAvailable();
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: EXPORT_FILTERS,
      };
      const win = senderWindow(sender);
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      const [path] = result.filePaths;
      // A cancelled dialog imports nothing; the contract has no separate answer for it.
      if (result.canceled || path === undefined) return { ok: true, imported: 0 };
      return store.importFrom(path, request.passphrase);
    });
  },
};
