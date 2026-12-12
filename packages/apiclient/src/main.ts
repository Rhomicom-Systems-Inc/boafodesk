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
  type Session,
} from 'electron';
import type { MainModule, MainRegistry } from '@boafodesk/contracts';
import { ApiHostClient, type HostProcess } from './main/api-host-client';
import { registerApiClientMain, type ConfirmPrompt } from './main/api-main';
import { messageOf } from './main/files';
import type { ApiHostRequest } from './shared/api-host-protocol';
import type { SpecHostRequest } from './shared/spec-host-protocol';

/**
 * The in-memory sessions api-host uses, one per generation. Main owns their
 * certificate check.
 */
const PARTITION = 'api-client';
let generation = 0;
const apiSession = (): Session =>
  session.fromPartition(generation === 0 ? PARTITION : `${PARTITION}-${generation}`);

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
    ...(withSession ? { session: apiSession() } : {}),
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
  const installVerifyProc = (): void => {
    apiSession().setCertificateVerifyProc((request, callback) => {
      callback(main.verifyCertificate(request));
    });
  };
  let apiHost: ApiHostClient | null = null;
  const main = registerApiClientMain(registry, {
    createApiHost: () => {
      apiHost = new ApiHostClient(
        () => forkHost<ApiHostRequest>('api-host.js', 'Boafodesk API host', true),
        timers,
      );
      return apiHost;
    },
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
    renewSession: () => {
      // The network service caches each verify result for the life of a
      // session, so a trust change takes a new session and a new api-host.
      generation += 1;
      installVerifyProc();
      apiHost?.renew();
    },
    dataDir: join(app.getPath('userData'), 'apiclient'),
  });

  registry.onReady(async () => {
    // Login prompts from servers and proxies are never answered: no 'login' handler.
    installVerifyProc();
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
