import { existsSync } from 'node:fs';
import { app, shell, type BrowserWindow } from 'electron';
import { autoUpdater, type AppUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import {
  UserFacingError,
  updatesEnabledSetting,
  type MainRegistry,
  type UpdateStatus,
} from '@boafodesk/contracts';
import { macSignatureDeps, verifyMacSignature } from './mac-signature';

/**
 * Checks GitHub Releases for new versions. The policy depends on how the app was installed:
 * - Windows (NSIS) and Linux AppImage download in the background and install on quit or
 *   when the user clicks restart. electron-updater checks each download against the
 *   SHA-512 hash in the release metadata.
 * - macOS downloads and installs the same way only when the app is signed with the Developer
 *   ID its build declared (mac-signature.ts). That is checked once, before the first check.
 *   Other macOS builds get a notice that links to the GitHub release page, because an
 *   unsigned app cannot replace itself.
 * - .deb and .rpm only tell the user a new version exists.
 * - Flatpak never checks. It updates through its package manager.
 *
 * The updates.enabled setting turns off the background checks only, and is
 * read at each one, so it applies without a restart. A check the user asks
 * for from the menu or the command palette runs either way.
 */

export const RELEASES_URL = 'https://github.com/Rhomicom-Systems-Inc/boafodesk/releases';
export const STARTUP_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** auto: download and install. notify: only report a new version. off: never check. */
export type UpdateMode = 'auto' | 'notify' | 'off';

export interface PolicyInput {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly enabled: boolean;
  /** Set by the AppImage runtime to the path of the running AppImage. */
  readonly appImagePath: string | undefined;
  /** The app runs inside a Flatpak sandbox. */
  readonly flatpak: boolean;
  /** macOS only: the app bundle carries a valid Developer ID signature of its declared team. */
  readonly macSigned: boolean;
}

export function updateMode(input: PolicyInput): UpdateMode {
  if (!input.isPackaged || !input.enabled || input.flatpak) return 'off';
  switch (input.platform) {
    case 'win32':
      return 'auto';
    case 'linux':
      return input.appImagePath ? 'auto' : 'notify';
    case 'darwin':
      return input.macSigned ? 'auto' : 'notify';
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

/** Flatpak sets FLATPAK_ID for the app and mounts /.flatpak-info in every sandbox. */
export function isFlatpak(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return Boolean(env['FLATPAK_ID']) || exists('/.flatpak-info');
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
  /** Reads the `updates.enabled` setting before each background check. */
  readonly isEnabled: () => boolean;
  /**
   * Checks the macOS app signature. Called at most once, before the first update check, and
   * only on macOS. Defaults to verifyMacSignature for the running app.
   */
  readonly macSigned?: () => Promise<boolean>;
}

export interface UpdaterController {
  /** On macOS this can change from 'notify' to 'auto' once the signature has been checked. */
  readonly mode: UpdateMode;
  status(): UpdateStatus;
  /** Starts the startup check (after a delay) and the periodic checks, which skip while disabled. */
  start(): void;
  stop(): void;
}

export function setupUpdater(
  registry: MainRegistry,
  windows: UpdaterWindows,
  options: UpdaterOptions,
): UpdaterController {
  registry.registerSetting(updatesEnabledSetting);
  const policy: PolicyInput = {
    platform: process.platform,
    isPackaged: app.isPackaged,
    // The setting gates each background check instead, see backgroundCheck.
    enabled: true,
    appImagePath: process.env['APPIMAGE'],
    flatpak: isFlatpak(process.env),
    macSigned: false,
  };
  let mode = updateMode(policy);
  // Running codesign at startup would slow it down, so the signature waits for the first check.
  const checkSignature = mode === 'notify' && policy.platform === 'darwin';
  const macSigned =
    options.macSigned ?? (() => verifyMacSignature(macSignatureDeps(app.getAppPath())));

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

  let ready: Promise<void> | undefined;
  const resolveMode = (): Promise<void> => {
    ready ??= (async () => {
      if (!checkSignature) return;
      let signed = false;
      try {
        signed = await macSigned();
      } catch (error) {
        console.error('[updater] Cannot check the app signature:', error);
      }
      mode = updateMode({ ...policy, macSigned: signed });
      configure(autoUpdater, mode === 'auto' ? 'auto' : 'notify');
    })();
    return ready;
  };

  if (mode !== 'off') {
    if (!checkSignature) configure(autoUpdater, mode);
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
    // A download in progress or waiting to install is the newest news already.
    if (current.state === 'downloading' || current.state === 'ready') return current;
    await resolveMode();
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      console.error('[updater] Update check failed:', error);
      broadcast({ state: 'error', message: errorMessage(error) });
    }
    return current;
  };

  const backgroundCheck = (): void => {
    if (!options.isEnabled()) return;
    void check();
  };

  registry.handle('updater:check', () => {
    if (mode === 'off') {
      throw new UserFacingError(
        policy.flatpak
          ? 'This build updates through Flatpak. Run flatpak update.'
          : 'This build does not check for updates.',
      );
    }
    return check();
  });

  // A window that starts listening after a status change asks for it.
  registry.handle('updater:getStatus', () => current);

  registry.handle('updater:install', () => {
    if (mode !== 'auto' || current.state !== 'ready') {
      throw new UserFacingError('No update is ready to install');
    }
    console.info('[updater] Restarting to install', current.version);
    autoUpdater.quitAndInstall(true, true);
  });

  registry.handle('updater:openDownload', async () => {
    if (mode !== 'notify' || current.state !== 'available' || !current.downloadUrl) {
      throw new UserFacingError('No download page to open');
    }
    const url = current.downloadUrl;
    if (!isAllowedDownloadUrl(url)) throw new UserFacingError('Download link is not allowed');
    console.info('[updater] Opening download page', url);
    await shell.openExternal(url);
  });

  const stop = (): void => {
    clearTimeout(startupTimer);
    clearInterval(intervalTimer);
    startupTimer = undefined;
    intervalTimer = undefined;
  };
  registry.onShutdown(stop);

  return {
    get mode() {
      return mode;
    },
    status: () => current,
    start() {
      if (mode === 'off' || startupTimer || intervalTimer) return;
      startupTimer = setTimeout(() => {
        startupTimer = undefined;
        backgroundCheck();
        intervalTimer = setInterval(backgroundCheck, CHECK_INTERVAL_MS);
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
