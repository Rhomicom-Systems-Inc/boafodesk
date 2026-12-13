import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  protocol,
  shell,
  type FileFilter,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import {
  LOCAL_FILE_SCHEME,
  RECENT_FILES_ENABLED_KEY,
  recentFilesEnabledSetting,
  type InvokeRequest,
  type IpcSender,
  type MainModule,
  type MainRegistry,
} from '@boafodesk/contracts';
import { writeAsset } from './assets';
import { readTextFile, statPath, writeTextFile } from './file-io';
import { listFolder } from './folders';
import { serveLocalFile } from './local-files';
import { PathAccessService } from './paths';
import { RecentFilesStore } from './recent';
import { EncodingLossError } from './text-codec';
import { listThemes, readTheme } from './themes';
import { FileWatchers } from './watchers';

export { IMAGE_CONTENT_TYPES } from './assets';
export { PathAccessService, canonicalPath, isCaseInsensitive, isInside } from './paths';
export { RecentFilesStore } from './recent';

/**
 * Lets renderers load local images through `kd-file://local/<path>`. Pass it
 * to the app's one protocol.registerSchemesAsPrivileged call, before the app
 * is ready: a second call replaces the first. The scheme is secure (no
 * mixed-content warnings) but not CORS-enabled, so pages cannot read the
 * bytes back with fetch.
 */
export const LOCAL_FILE_SCHEME_PRIVILEGES = {
  scheme: LOCAL_FILE_SCHEME,
  privileges: { standard: true, secure: true },
} as const;

const ALL_FILES: FileFilter = { name: 'All files', extensions: ['*'] };

const FILTERS: Readonly<Record<string, FileFilter[]>> = {
  any: [ALL_FILES],
  markdown: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] }, ALL_FILES],
  html: [{ name: 'HTML', extensions: ['html', 'htm'] }],
  pdf: [{ name: 'PDF', extensions: ['pdf'] }],
  docx: [{ name: 'Word document', extensions: ['docx'] }],
  epub: [{ name: 'EPUB', extensions: ['epub'] }],
};

function senderWindow(sender: IpcSender): BrowserWindow | null {
  return BrowserWindow.fromId(sender.windowId);
}

async function showOpen(
  sender: IpcSender,
  options: OpenDialogOptions,
): Promise<Electron.OpenDialogReturnValue> {
  const win = senderWindow(sender);
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
}

async function showSave(
  sender: IpcSender,
  options: SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> {
  const win = senderWindow(sender);
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
}

export const mainModule: MainModule = {
  id: 'files',
  register(registry) {
    const userData = app.getPath('userData');
    const themesFolder = join(userData, 'themes');
    const access = new PathAccessService(userData);
    registry.provide('paths', access);
    const recent = new RecentFilesStore(userData, access);
    registry.provide('recentFiles', recent);
    registry.registerSetting(recentFilesEnabledSetting);
    registry.onReady(() => {
      const settings = registry.service('settings');
      recent.setEnabled(settings.get<boolean>(RECENT_FILES_ENABLED_KEY));
      settings.onChange(RECENT_FILES_ENABLED_KEY, (value) => recent.setEnabled(value === true));
    });

    const requireAllowed = (path: string): void => {
      if (!access.isAllowed(path)) throw new Error('Access to this path was not granted');
    };

    const broadcastProjects = (): void => {
      const folders = [...access.projectFolders()];
      for (const win of BrowserWindow.getAllWindows()) {
        registry.send(win.id, 'project:changed', { folders });
      }
    };

    registerWatching(registry, requireAllowed);

    registry.handle('dialog:openFiles', async (request, sender) => {
      const result = await showOpen(sender, {
        properties: ['openFile', 'multiSelections'],
        filters: FILTERS[request.filter ?? 'any'],
      });
      if (result.canceled) return { paths: [] };
      for (const path of result.filePaths) {
        access.grant(path);
        recent.markPicked(path);
      }
      return { paths: result.filePaths };
    });

    registry.handle('dialog:saveAs', async (request, sender) => {
      const options: SaveDialogOptions = { filters: FILTERS[request.filter ?? 'any'] };
      if (request.defaultPath !== undefined) {
        // Only a granted path may preselect a folder; otherwise just the name.
        options.defaultPath = access.isAllowed(request.defaultPath)
          ? request.defaultPath
          : basename(request.defaultPath);
      }
      const result = await showSave(sender, options);
      if (result.canceled || result.filePath === undefined || result.filePath === '') {
        return { path: null };
      }
      access.grant(result.filePath);
      return { path: result.filePath };
    });

    registry.handle('file:grantDropped', (request) => {
      for (const path of request.paths) {
        access.grant(path);
        recent.markPicked(path);
      }
    });

    registry.handle('file:reveal', (request) => {
      requireAllowed(request.path);
      shell.showItemInFolder(request.path);
    });

    registry.handle('recent:list', () => [...recent.list()]);

    registry.handle('recent:open', async (request) => ({ path: await recent.open(request.id) }));

    registry.handle('recent:opened', (request) => recent.opened(request.path));

    registry.handle('recent:clear', () => recent.clear());

    registry.handle('file:stat', async (request) => {
      requireAllowed(request.path);
      return statPath(request.path);
    });

    registry.handle('file:read', async (request) => {
      requireAllowed(request.path);
      return readTextFile(request.path);
    });

    registry.handle('file:write', async (request) => {
      requireAllowed(request.path);
      try {
        return await writeTextFile(request);
      } catch (error) {
        if (error instanceof EncodingLossError) return { ok: false, reason: 'unencodable' };
        throw error;
      }
    });

    registry.handle('file:writeAsset', async (request) => {
      requireAllowed(request.documentPath);
      const written = await writeAsset(
        request.documentPath,
        request.fileName,
        request.data,
        (path) => access.isAllowed(path),
      );
      // Lets the image show even when only the document itself was granted.
      access.grant(written.absolutePath);
      return { relativePath: written.relativePath };
    });

    registry.handle('folder:list', async (request) => {
      requireAllowed(request.path);
      return listFolder(request.path, access);
    });

    registry.handle('project:list', () => [...access.projectFolders()]);

    registry.handle('project:add', async (_request, sender) => {
      const result = await showOpen(sender, { properties: ['openDirectory', 'createDirectory'] });
      const [chosen] = result.filePaths;
      if (result.canceled || chosen === undefined) return { path: null };
      const folder = access.addProject(chosen);
      broadcastProjects();
      return { path: folder };
    });

    registry.handle('project:remove', (request) => {
      access.removeProject(request.path);
      broadcastProjects();
    });

    registry.handle('theme:list', () => listThemes(themesFolder));

    registry.handle('theme:read', async (request) => ({
      css: await readTheme(themesFolder, request.id),
    }));

    registry.handle('theme:openFolder', async () => {
      await mkdir(themesFolder, { recursive: true });
      const failure = await shell.openPath(themesFolder);
      if (failure !== '') throw new Error(`Could not open the themes folder: ${failure}`);
    });

    protocol.handle(LOCAL_FILE_SCHEME, (req) => serveLocalFile(req.url, access));
  },
};

function registerWatching(registry: MainRegistry, requireAllowed: (path: string) => void): void {
  const watchers = new FileWatchers((windowId, change) =>
    registry.send(windowId, 'file:changed', change),
  );
  registry.provide('fileWrites', {
    noteWrite: (path, mtimeMs) => watchers.noteWrite(path, mtimeMs),
  });
  const tracked = new Set<number>();

  const trackWindow = (windowId: number): void => {
    if (tracked.has(windowId)) return;
    const win = BrowserWindow.fromId(windowId);
    if (!win) return;
    tracked.add(windowId);
    const stop = (): void => {
      tracked.delete(windowId);
      watchers.unwatchWindow(windowId);
    };
    // A new page or a crashed renderer has none of the old page's documents,
    // so its watches would never be released. The new page watches again.
    const { webContents } = win;
    webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) watchers.unwatchWindow(windowId);
    });
    webContents.on('render-process-gone', () => watchers.unwatchWindow(windowId));
    webContents.once('destroyed', stop);
    win.once('closed', stop);
  };

  registry.handle('file:watch', (request: InvokeRequest<'file:watch'>, sender) => {
    requireAllowed(request.path);
    trackWindow(sender.windowId);
    watchers.watch(sender.windowId, request.path);
  });

  registry.handle('file:unwatch', (request, sender) => {
    watchers.unwatch(sender.windowId, request.path);
  });

  registry.onShutdown(() => watchers.closeAll());
}
