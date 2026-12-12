import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  session,
  utilityProcess,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import type { MainModule, MainRegistry } from '@boafodesk/contracts';
import { ApiHostClient, type HostProcess } from './main/api-host-client';
import { registerApiClientMain, type ConfirmPrompt } from './main/api-main';
import { messageOf } from './main/files';
import type { ApiHostRequest } from './shared/api-host-protocol';
import type { SpecHostRequest } from './shared/spec-host-protocol';

/** The in-memory session api-host uses. Main owns its certificate check. */
const PARTITION = 'api-client';

const timers = {
  set: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clear: (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function forkHost<Request>(
  entry: string,
  serviceName: string,
  withSession: boolean,
): HostProcess<Request> {
  const child = utilityProcess.fork(join(__dirname, entry), [], {
    serviceName,
    stdio: 'inherit',
    // api-spec-host gets no session: it never uses the network.
    ...(withSession ? { session: session.fromPartition(PARTITION) } : {}),
  });
  return {
    postMessage: (message: Request) => child.postMessage(message),
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.on('exit', listener),
    kill: () => {
      child.kill();
    },
  };
}

/** The window a dialog belongs to, if it is still open. */
const windowOf = (windowId: number): BrowserWindow | null => BrowserWindow.fromId(windowId);

/**
 * Asks the user in a native dialog on the window. End-to-end tests set
 * BOAFODESK_E2E=1 and cannot click a native dialog, so there the answer comes
 * from BOAFODESK_E2E_CONFIRM ("yes" agrees, anything else declines).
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
  const win = windowOf(windowId);
  const result = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return result.response === 0;
}

async function openPath(windowId: number, options: OpenDialogOptions): Promise<string | null> {
  const win = windowOf(windowId);
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function registerApiClient(registry: MainRegistry): void {
  const main = registerApiClientMain(registry, {
    createApiHost: () =>
      new ApiHostClient(
        () => forkHost<ApiHostRequest>('api-host.js', 'Boafodesk API host', true),
        timers,
      ),
    forkSpecHost: () =>
      forkHost<SpecHostRequest>('api-spec-host.js', 'Boafodesk API spec parser', false),
    windowIds: () => BrowserWindow.getAllWindows().map((win) => win.id),
    confirm,
    pickFolder: (windowId, purpose) =>
      openPath(windowId, {
        title:
          purpose === 'create' ? 'Choose an empty folder for the collection' : 'Open a collection',
        properties: ['openDirectory', 'createDirectory'],
      }),
    pickSpecFile: (windowId) =>
      openPath(windowId, {
        title: 'Open an API spec',
        properties: ['openFile'],
        filters: [
          { name: 'OpenAPI or Swagger', extensions: ['json', 'yaml', 'yml'] },
          { name: 'All files', extensions: ['*'] },
        ],
      }),
    async saveAsPath(windowId, defaultName) {
      const win = windowOf(windowId);
      const options: SaveDialogOptions = {
        defaultPath: join(app.getPath('downloads'), defaultName),
      };
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    closeAllConnections: () => session.fromPartition(PARTITION).closeAllConnections(),
    dataDir: join(app.getPath('userData'), 'apiclient'),
  });

  registry.onReady(async () => {
    // Login prompts from servers and proxies are never answered: no 'login' handler.
    session.fromPartition(PARTITION).setCertificateVerifyProc((request, callback) => {
      callback(main.verifyCertificate(request));
    });
    try {
      await main.startup();
    } catch (error) {
      console.error(`apiclient: could not prepare the spool folder: ${messageOf(error)}`);
    }
  });
}

/**
 * The API client in main: forks api-host and api-spec-host, owns the
 * api-client session's certificate check, resolves variables and secrets,
 * and keeps collections, environments, history and spool files.
 */
export const mainModule: MainModule = {
  id: 'apiclient',
  register: registerApiClient,
};
