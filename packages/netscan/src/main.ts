import { existsSync } from 'node:fs';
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
import { firstExecutable } from './shared/command';
import { registerNetscanMain, type ConfirmPrompt } from './main/netscan-main';
import { registerNetToolsMain } from './main/nettools-main';
import { readDefaultRoute } from './main/route';
import { ScanHostClient, type HostProcess } from './main/scan-host-client';
import { ToolHostClient } from './main/tool-host-client';
import { netscanSettings } from './settings';

const forkHost = (serviceName: string): HostProcess => {
  const child = utilityProcess.fork(join(__dirname, 'scan-host.js'), [], {
    serviceName,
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

const forkScanHost = (): HostProcess => forkHost('Boafodesk scan host');
const forkToolHost = (): HostProcess => forkHost('Boafodesk network tools');

const timers = {
  set: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clear: (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Calls the listener when a window's page is gone: the window closed, the
 * page reloaded or navigated, or its renderer crashed. A reloaded page has
 * lost the ids of its runs, so main ends them.
 */
function onWindowGone(listener: (windowId: number) => void): void {
  app.on('browser-window-created', (_event, win) => {
    const id = win.id;
    const contents = win.webContents;
    contents.on('destroyed', () => listener(id));
    contents.on('render-process-gone', () => listener(id));
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) listener(id);
    });
  });
}

/** Flatpak sets FLATPAK_ID for the app and mounts /.flatpak-info in every sandbox. */
const isFlatpak = (): boolean => Boolean(process.env['FLATPAK_ID']) || existsSync('/.flatpak-info');

function registerNetscan(registry: MainRegistry): void {
  for (const setting of netscanSettings) registry.registerSetting(setting);
  registerNetscanMain(registry, {
    createScanHost: () => new ScanHostClient(forkScanHost, timers),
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
  registerNetToolsMain(registry, {
    createToolHost: () => new ToolHostClient(forkToolHost, timers),
    windowIds: () => BrowserWindow.getAllWindows().map((win) => win.id),
    onWindowGone,
    platform: process.platform,
    env: process.env,
    find: firstExecutable,
    isFlatpak,
  });
}

/**
 * The IP scanner (scans, saved scans, diffs, CSV export, Wake-on-LAN and the
 * vendor list) and the network tools.
 */
export const mainModule: MainModule = {
  id: 'netscan',
  register: registerNetscan,
};
