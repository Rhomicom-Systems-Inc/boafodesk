import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import type { RendererEntry } from './security';

/** Creates and tracks app windows. Every window uses the same hardened settings. */
export class WindowManager {
  private readonly windows = new Map<number, BrowserWindow>();

  constructor(private readonly entry: RendererEntry) {}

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

    if (this.entry.kind === 'dev') {
      void win.loadURL(this.entry.url);
    } else {
      void win.loadFile(this.entry.path);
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
