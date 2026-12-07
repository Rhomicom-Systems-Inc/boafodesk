import { join } from 'node:path';
import { BrowserWindow } from 'electron';

/** Creates and tracks app windows. Every window uses the same hardened settings. */
export class WindowManager {
  private readonly windows = new Map<number, BrowserWindow>();

  create(): BrowserWindow {
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 640,
      minHeight: 400,
      show: false,
      title: 'Kentedesk',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webviewTag: false,
        spellcheck: true,
      },
    });
    const id = win.id;
    this.windows.set(id, win);
    win.on('closed', () => this.windows.delete(id));
    win.once('ready-to-show', () => win.show());

    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl) {
      void win.loadURL(devUrl);
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'));
    }
    return win;
  }

  get(windowId: number): BrowserWindow | undefined {
    const win = this.windows.get(windowId);
    return win && !win.isDestroyed() ? win : undefined;
  }

  /** The managed window that owns these web contents, if any. */
  fromWebContents(contents: Electron.WebContents): BrowserWindow | undefined {
    const win = BrowserWindow.fromWebContents(contents);
    return win && this.windows.get(win.id) === win ? win : undefined;
  }

  all(): BrowserWindow[] {
    return [...this.windows.values()].filter((w) => !w.isDestroyed());
  }
}
