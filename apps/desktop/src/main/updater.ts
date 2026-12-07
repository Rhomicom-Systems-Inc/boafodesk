import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, shell, type BrowserWindow } from 'electron';
import { autoUpdater, type AppUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { z } from 'zod';
import type { MainRegistry, SettingDefinition, UpdateStatus } from '@kentedesk/contracts';

/**
 * Checks GitHub Releases for new versions.
 *
 * Builds are unsigned until M5, so the policy depends on how the app was installed:
 * - Windows (NSIS) and Linux AppImage download in the background and install on quit or
 *   when the user clicks restart. electron-updater checks each download against the
 *   SHA-512 hash in the release metadata.
 * - macOS, .deb and .rpm only tell the user a new version exists. On macOS the notice links
 *   to the GitHub release page, because an unsigned app cannot replace itself.
 */

export const RELEASES_URL = 'https://github.com/Rhomicom-Systems-Inc/kentedesk/releases';
export const STARTUP_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const UPDATES_ENABLED_KEY = 'updates.enabled';

export const updatesEnabledSetting: SettingDefinition<boolean> = {
  key: UPDATES_ENABLED_KEY,
  titleKey: 'settings.updates.enabled',
  schema: z.boolean(),
  defaultValue: true,
};

/** auto: download and install. notify: only report a new version. off: never check. */
export type UpdateMode = 'auto' | 'notify' | 'off';

export interface PolicyInput {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly enabled: boolean;
  /** Set by the AppImage runtime to the path of the running AppImage. */
  readonly appImagePath: string | undefined;
}

export function updateMode(input: PolicyInput): UpdateMode {
  if (!input.isPackaged || !input.enabled) return 'off';
  switch (input.platform) {
    case 'win32':
      return 'auto';
    case 'linux':
      return input.appImagePath ? 'auto' : 'notify';
    case 'darwin':
      return 'notify';
    default:
      return 'off';
  }
}

const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** The GitHub release page for a version, or undefined if the version is not plain semver. */
export function releasePageUrl(version: string): string | undefined {
  if (!versionPattern.test(version)) return undefined;
  return `${RELEASES_URL}/tag/v${encodeURIComponent(version)}`;
}

/** Only https links to github.com may be opened from the update notice. */
export function isAllowedDownloadUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === 'github.com' &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}

/**
 * Reads `updates.enabled` from `settings.json` in the user data folder. Missing file or key
 * means enabled. A file that cannot be parsed is logged and treated as enabled. The settings
 * store replaces this function when it lands.
 */
export function readUpdatesEnabled(userDataDir: string): boolean {
  const file = join(userDataDir, 'settings.json');
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    console.error('[updater] Cannot read settings file:', error);
    return true;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && UPDATES_ENABLED_KEY in parsed) {
      const value = (parsed as Record<string, unknown>)[UPDATES_ENABLED_KEY];
      return updatesEnabledSetting.schema.safeParse(value).data ?? true;
    }
    return true;
  } catch (error) {
    console.error('[updater] Settings file is not valid JSON:', error);
    return true;
  }
}

export function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const firstLine = text.split('\n', 1)[0] ?? '';
  return firstLine.length > 200 ? `${firstLine.slice(0, 197)}...` : firstLine;
}

export interface UpdaterWindows {
  all(): BrowserWindow[];
}

export interface UpdaterOptions {
  /** Swappable for the settings store later. */
  readonly isEnabled?: () => boolean;
}

export interface UpdaterController {
  readonly mode: UpdateMode;
  status(): UpdateStatus;
  /** Starts the startup check (after a delay) and the periodic checks. */
  start(): void;
  stop(): void;
}

export function setupUpdater(
  registry: MainRegistry,
  windows: UpdaterWindows,
  options: UpdaterOptions = {},
): UpdaterController {
  const isEnabled = options.isEnabled ?? (() => readUpdatesEnabled(app.getPath('userData')));
  const mode = updateMode({
    platform: process.platform,
    isPackaged: app.isPackaged,
    enabled: isEnabled(),
    appImagePath: process.env['APPIMAGE'],
  });

  let current: UpdateStatus = { state: 'idle' };
  let startupTimer: NodeJS.Timeout | undefined;
  let intervalTimer: NodeJS.Timeout | undefined;

  const broadcast = (status: UpdateStatus): void => {
    current = status;
    for (const win of windows.all()) {
      try {
        registry.send(win.id, 'updater:status', status);
      } catch (error) {
        console.error('[updater] Cannot send status to window', win.id, error);
      }
    }
  };

  registry.registerSetting(updatesEnabledSetting);

  if (mode !== 'off') {
    configure(autoUpdater, mode);
    autoUpdater.on('checking-for-update', () => broadcast({ state: 'checking' }));
    autoUpdater.on('update-not-available', () => broadcast({ state: 'none' }));
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      if (mode === 'auto') {
        broadcast({ state: 'downloading', percent: 0 });
        return;
      }
      const downloadUrl = releasePageUrl(info.version);
      broadcast(
        downloadUrl
          ? { state: 'available', version: info.version, downloadUrl }
          : { state: 'available', version: info.version },
      );
    });
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      const percent = Math.min(100, Math.max(0, progress.percent));
      broadcast({ state: 'downloading', percent: Number.isFinite(percent) ? percent : 0 });
    });
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      broadcast({ state: 'ready', version: info.version });
    });
    autoUpdater.on('error', (error: unknown) => {
      console.error('[updater] Update failed:', error);
      broadcast({ state: 'error', message: errorMessage(error) });
    });
  }

  const check = async (): Promise<UpdateStatus> => {
    if (mode === 'off') return current;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      console.error('[updater] Update check failed:', error);
      broadcast({ state: 'error', message: errorMessage(error) });
    }
    return current;
  };

  registry.handle('updater:check', () => check());

  registry.handle('updater:install', () => {
    if (mode !== 'auto' || current.state !== 'ready') {
      throw new Error('No update is ready to install');
    }
    console.info('[updater] Restarting to install', current.version);
    autoUpdater.quitAndInstall(true, true);
  });

  registry.handle('updater:openDownload', async () => {
    if (mode !== 'notify' || current.state !== 'available' || !current.downloadUrl) {
      throw new Error('No download page to open');
    }
    const url = current.downloadUrl;
    if (!isAllowedDownloadUrl(url)) throw new Error('Download link is not allowed');
    console.info('[updater] Opening download page', url);
    await shell.openExternal(url);
  });

  // A window opened after a status change still learns about the pending update.
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('did-finish-load', () => {
      if (current.state === 'idle') return;
      try {
        registry.send(win.id, 'updater:status', current);
      } catch (error) {
        console.error('[updater] Cannot send status to new window', win.id, error);
      }
    });
  });

  const stop = (): void => {
    clearTimeout(startupTimer);
    clearInterval(intervalTimer);
    startupTimer = undefined;
    intervalTimer = undefined;
  };
  registry.onShutdown(stop);

  return {
    mode,
    status: () => current,
    start() {
      if (mode === 'off' || startupTimer || intervalTimer) return;
      startupTimer = setTimeout(() => {
        startupTimer = undefined;
        void check();
        intervalTimer = setInterval(() => void check(), CHECK_INTERVAL_MS);
      }, STARTUP_DELAY_MS);
    },
    stop,
  };
}

function configure(updater: AppUpdater, mode: 'auto' | 'notify'): void {
  updater.logger = {
    info: (message?: unknown) => console.info('[updater]', message),
    warn: (message?: unknown) => console.warn('[updater]', message),
    error: (message?: unknown) => console.error('[updater]', message),
  };
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.autoDownload = mode === 'auto';
  updater.autoInstallOnAppQuit = mode === 'auto';
}
