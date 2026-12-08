import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  net,
  utilityProcess,
  type MessageBoxOptions,
  type SaveDialogOptions,
} from 'electron';
import type { MainModule, MainRegistry } from '@boafodesk/contracts';
import type { HostRequest } from './host/protocol';
import { registerNetscanMain, type ConfirmPrompt } from './main/netscan-main';
import { readDefaultRoute } from './main/route';
import { ScanHostClient, type HostProcess } from './main/scan-host-client';
import { netscanSettings } from './settings';

const forkScanHost = (): HostProcess => {
  const child = utilityProcess.fork(join(__dirname, 'scan-host.js'), [], {
    serviceName: 'Boafodesk scan host',
    stdio: 'inherit',
  });
  return {
    postMessage: (message: HostRequest) => child.postMessage(message),
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.on('exit', listener),
    kill: () => {
      child.kill();
    },
  };
};

/**
 * Asks the user in a native dialog on the window. End-to-end tests set
 * BOAFODESK_E2E=1 and cannot click a native dialog, so there the answer comes
 * from BOAFODESK_E2E_CONFIRM ("yes" agrees, anything else declines) and no
 * dialog is drawn.
 */
async function confirm(windowId: number, prompt: ConfirmPrompt): Promise<boolean> {
  if (process.env['BOAFODESK_E2E'] === '1') return process.env['BOAFODESK_E2E_CONFIRM'] === 'yes';
  const options: MessageBoxOptions = {
    type: 'warning',
    buttons: [prompt.confirmLabel, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    message: prompt.message,
    detail: prompt.detail,
  };
  const win = BrowserWindow.fromId(windowId);
  const result = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return result.response === 0;
}

function registerNetscan(registry: MainRegistry): void {
  for (const setting of netscanSettings) registry.registerSetting(setting);
  registerNetscanMain(registry, {
    createScanHost: () =>
      new ScanHostClient(forkScanHost, {
        set: (callback, ms) => setTimeout(callback, ms),
        clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      }),
    windowIds: () => BrowserWindow.getAllWindows().map((win) => win.id),
    interfaces: () => networkInterfaces(),
    defaultRoute: (table) => readDefaultRoute(table, { platform: process.platform }),
    confirm,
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
    ouiDir: () => join(app.getPath('userData'), 'netscan'),
    fetch: (url, init) => net.fetch(url, init),
  });
}

/** The IP scanner: scans, saved scans, diffs, CSV export, Wake-on-LAN and the vendor list. */
export const mainModule: MainModule = {
  id: 'netscan',
  register: registerNetscan,
};
