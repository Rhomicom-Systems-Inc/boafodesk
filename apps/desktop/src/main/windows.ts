import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import type { Bounds } from '@boafodesk/workspace/main';
import type { RendererEntry } from './security';
// Linux takes the window and taskbar icon from the window. macOS and Windows use the app bundle's.
import linuxIcon from '../../build/icons/512x512.png?asset';

export interface WindowOptions {
  /** Position and size; the default size centered when absent. */
  readonly bounds?: Bounds | null;
  readonly maximized?: boolean;
  readonly fullScreen?: boolean;
}

/** Creates and tracks app windows. Every window uses the same hardened settings. */
export class WindowManager {
  private readonly windows = new Map<number, BrowserWindow>();
  private readonly createdListeners = new Set<(win: BrowserWindow) => void>();
  private backgroundColor: () => string | undefined = () => undefined;
  private titleBarOverlay: () => Electron.TitleBarOverlayOptions | undefined = () => undefined;

  constructor(private readonly entry: RendererEntry) {}

  create(options: WindowOptions = {}): BrowserWindow {
    const bounds = options.bounds ?? null;
    const backgroundColor = this.backgroundColor();
    const titleBarStyleOptions =
      process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 10 } }
        : process.platform === 'win32'
          ? {
              titleBarStyle: 'hidden' as const,
              titleBarOverlay: this.titleBarOverlay() ?? {
                color: '#00000000',
                symbolColor: '#e6e6e6',
                height: 32,
              },
            }
          : {};
    const win = new BrowserWindow({
      ...(bounds ?? { width: 1280, height: 800 }),
      minWidth: 640,
      minHeight: 400,
      show: false,
      title: 'Boafodesk',
      ...titleBarStyleOptions,
      ...(backgroundColor ? { backgroundColor } : {}),
      ...(process.platform === 'linux' ? { icon: linuxIcon } : {}),
      // Keep the window material in background windows too, so the chosen transparency stays.
      // Vibrancy must be given at creation, even when the theme is solid: only then does
      // Chromium treat the window as see-through and clear old frames. Turned on later
      // alone, translucent areas keep ghosts of earlier frames while an HTML preview is
      // open. Appearance removes the material at once when it is not wanted.
      ...(process.platform === 'darwin'
        ? { visualEffectState: 'active' as const, vibrancy: 'under-window' as const }
        : {}),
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
    win.once('ready-to-show', () => {
      win.show();
      // The first show() can center a window on macOS, so put it back where it was saved.
      if (bounds) win.setBounds(bounds);
      if (options.maximized) win.maximize();
      if (options.fullScreen) win.setFullScreen(true);
    });
    for (const listener of this.createdListeners) listener(win);

    if (this.entry.kind === 'dev') {
      void win.loadURL(this.entry.url);
    } else {
      void win.loadFile(this.entry.path);
    }
    return win;
  }

  /** The background of new windows, from the theme, so they open without a white flash. */
  setBackgroundColor(provider: () => string): void {
    this.backgroundColor = provider;
  }

  /** Title bar overlay colors on Windows, updated from the active theme. */
  setTitleBarOverlay(provider: () => Electron.TitleBarOverlayOptions | undefined): void {
    this.titleBarOverlay = provider;
  }

  /** Called for every window this manager creates, before its page loads. */
  onCreated(listener: (win: BrowserWindow) => void): void {
    this.createdListeners.add(listener);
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
