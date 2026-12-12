import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InvokeChannel,
  InvokeHandler,
  MainRegistry,
  UpdateStatus,
} from '@boafodesk/contracts';

const mocks = await vi.hoisted(async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  const updater = Object.assign(new Emitter(), {
    logger: null as unknown,
    allowPrerelease: true,
    allowDowngrade: true,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checkForUpdates: vi.fn(async () => null),
    downloadUpdate: vi.fn(async () => []),
    quitAndInstall: vi.fn(),
  });
  const app = Object.assign(new Emitter(), {
    isPackaged: true,
    getPath: vi.fn(() => '/nonexistent-user-data'),
  });
  const shell = { openExternal: vi.fn(async () => undefined) };
  return { updater, app, shell };
});

vi.mock('electron', () => ({ app: mocks.app, shell: mocks.shell }));
vi.mock('electron-updater', () => ({ autoUpdater: mocks.updater }));

const {
  CHECK_INTERVAL_MS,
  STARTUP_DELAY_MS,
  isAllowedDownloadUrl,
  isFlatpak,
  releasePageUrl,
  setupUpdater,
  updateMode,
} = await import('./updater');

type AnyHandler = (request: unknown, sender: { windowId: number }) => unknown;

class FakeRegistry implements MainRegistry {
  readonly handlers = new Map<InvokeChannel, AnyHandler>();
  readonly sent: Array<{ windowId: number; payload: unknown }> = [];
  readonly settings: string[] = [];
  readonly shutdown: Array<() => void | Promise<void>> = [];

  handle<C extends InvokeChannel>(channel: C, handler: InvokeHandler<C>): void {
    this.handlers.set(channel, handler as unknown as AnyHandler);
  }
  send: MainRegistry['send'] = (windowId, _channel, payload) => {
    this.sent.push({ windowId, payload });
  };
  registerSetting: MainRegistry['registerSetting'] = (setting) => {
    this.settings.push(setting.key);
  };
  sendPort(): boolean {
    return false;
  }
  registerMigrations(): void {}
  provide(): void {}
  service(): never {
    throw new Error('No services in this test');
  }
  onReady(): void {}
  onShutdown(listener: () => void | Promise<void>): void {
    this.shutdown.push(listener);
  }
  async invoke(channel: InvokeChannel): Promise<unknown> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return handler(undefined, { windowId: 1 });
  }
}

const windows = {
  all: () => [{ id: 1 }, { id: 2 }] as unknown as Electron.BrowserWindow[],
};

const originalPlatform = process.platform;
function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform });
}

beforeEach(() => {
  mocks.updater.removeAllListeners();
  mocks.app.removeAllListeners();
  mocks.app.isPackaged = true;
  mocks.updater.checkForUpdates.mockReset().mockResolvedValue(null);
  mocks.updater.quitAndInstall.mockReset();
  mocks.shell.openExternal.mockReset().mockResolvedValue(undefined);
  delete process.env['APPIMAGE'];
  delete process.env['FLATPAK_ID'];
});

const unsigned = (): Promise<boolean> => Promise.resolve(false);

afterEach(() => {
  setPlatform(originalPlatform);
  vi.useRealTimers();
});

describe('updateMode', () => {
  const base = {
    isPackaged: true,
    enabled: true,
    appImagePath: undefined,
    flatpak: false,
    macSigned: false,
  };

  it('downloads on Windows and AppImage', () => {
    expect(updateMode({ ...base, platform: 'win32' })).toBe('auto');
    expect(updateMode({ ...base, platform: 'linux', appImagePath: '/tmp/K.AppImage' })).toBe(
      'auto',
    );
  });

  it('downloads on macOS only when the Developer ID signature checks out', () => {
    expect(updateMode({ ...base, platform: 'darwin', macSigned: true })).toBe('auto');
    expect(updateMode({ ...base, platform: 'darwin', macSigned: false })).toBe('notify');
  });

  it('is off under Flatpak', () => {
    expect(updateMode({ ...base, platform: 'linux', flatpak: true })).toBe('off');
    expect(
      updateMode({ ...base, platform: 'linux', flatpak: true, appImagePath: '/tmp/K.AppImage' }),
    ).toBe('off');
  });

  it('only notifies on unsigned macOS and on .deb or .rpm installs', () => {
    expect(updateMode({ ...base, platform: 'darwin' })).toBe('notify');
    expect(updateMode({ ...base, platform: 'linux' })).toBe('notify');
  });

  it('is off when not packaged, turned off, or on other platforms', () => {
    expect(updateMode({ ...base, platform: 'win32', isPackaged: false })).toBe('off');
    expect(updateMode({ ...base, platform: 'darwin', enabled: false })).toBe('off');
    expect(updateMode({ ...base, platform: 'freebsd' })).toBe('off');
  });
});

describe('isFlatpak', () => {
  it('detects FLATPAK_ID or /.flatpak-info', () => {
    expect(isFlatpak({ FLATPAK_ID: 'com.rhomicom.boafodesk' }, () => false)).toBe(true);
    expect(isFlatpak({}, (path) => path === '/.flatpak-info')).toBe(true);
    expect(isFlatpak({ FLATPAK_ID: '' }, () => false)).toBe(false);
    expect(isFlatpak({}, () => false)).toBe(false);
  });
});

describe('releasePageUrl', () => {
  it('links to the GitHub release tag', () => {
    expect(releasePageUrl('0.0.2')).toBe(
      'https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/tag/v0.0.2',
    );
    expect(releasePageUrl('1.2.3-beta.1')).toBe(
      'https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/tag/v1.2.3-beta.1',
    );
  });

  it('rejects versions that are not semver', () => {
    expect(releasePageUrl('../../evil')).toBeUndefined();
    expect(releasePageUrl('1.0')).toBeUndefined();
    expect(releasePageUrl('1.0.0/../x')).toBeUndefined();
  });
});

describe('isAllowedDownloadUrl', () => {
  it('allows https github.com links', () => {
    expect(isAllowedDownloadUrl(releasePageUrl('0.0.2') ?? '')).toBe(true);
  });

  it.each([
    'http://github.com/Rhomicom-Systems-Inc/boafodesk/releases',
    'https://github.com.evil.example/x',
    'https://evil.example/github.com',
    'https://user@github.com/x',
    'https://github.com:8443/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'not a url',
  ])('rejects %s', (url) => {
    expect(isAllowedDownloadUrl(url)).toBe(false);
  });
});

describe('setupUpdater', () => {
  it('registers the setting and handlers even when off', async () => {
    mocks.app.isPackaged = false;
    setPlatform('win32');
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, { isEnabled: () => true });
    expect(controller.mode).toBe('off');
    expect(registry.settings).toEqual(['updates.enabled']);
    expect([...registry.handlers.keys()].sort()).toEqual([
      'updater:check',
      'updater:getStatus',
      'updater:install',
      'updater:openDownload',
    ]);
    await expect(registry.invoke('updater:check')).rejects.toThrow(
      'This build does not check for updates.',
    );
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('skips background checks while the setting is off, read at each check', async () => {
    vi.useFakeTimers();
    setPlatform('darwin');
    let enabled = false;
    const registry = new FakeRegistry();
    const macSigned = vi.fn(unsigned);
    const controller = setupUpdater(registry, windows, { isEnabled: () => enabled, macSigned });
    expect(controller.mode).toBe('notify');
    controller.start();
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
    expect(macSigned).not.toHaveBeenCalled();
    enabled = true;
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    enabled = false;
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it('checks when the user asks even with the setting off', async () => {
    setPlatform('darwin');
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => false, macSigned: unsigned });
    mocks.updater.checkForUpdates.mockImplementation(async () => {
      mocks.updater.emit('update-not-available', { version: '0.0.1' });
      return null;
    });
    await expect(registry.invoke('updater:check')).resolves.toEqual({ state: 'none' });
  });

  it('does not check again while an update downloads or waits to install', async () => {
    setPlatform('win32');
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => true });
    mocks.updater.emit('update-available', { version: '0.0.2' });
    await expect(registry.invoke('updater:check')).resolves.toEqual({
      state: 'downloading',
      percent: 0,
    });
    mocks.updater.emit('update-downloaded', { version: '0.0.2' });
    await expect(registry.invoke('updater:check')).resolves.toEqual({
      state: 'ready',
      version: '0.0.2',
    });
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('is off under Flatpak', async () => {
    setPlatform('linux');
    process.env['FLATPAK_ID'] = 'com.rhomicom.boafodesk';
    process.env['APPIMAGE'] = '/tmp/Boafodesk.AppImage';
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, { isEnabled: () => true });
    expect(controller.mode).toBe('off');
    await expect(registry.invoke('updater:check')).rejects.toThrow(/through Flatpak/);
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('on unsigned macOS reports the release page and never downloads', async () => {
    setPlatform('darwin');
    mocks.updater.autoDownload = true;
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, {
      isEnabled: () => true,
      macSigned: unsigned,
    });

    mocks.updater.checkForUpdates.mockImplementation(async () => {
      mocks.updater.emit('update-available', { version: '0.0.2' });
      return null;
    });
    const expected: UpdateStatus = {
      state: 'available',
      version: '0.0.2',
      downloadUrl: 'https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/tag/v0.0.2',
    };
    await expect(registry.invoke('updater:check')).resolves.toEqual(expected);
    expect(controller.mode).toBe('notify');
    expect(mocks.updater.autoDownload).toBe(false);
    expect(mocks.updater.autoInstallOnAppQuit).toBe(false);
    expect(mocks.updater.allowPrerelease).toBe(false);
    expect(mocks.updater.allowDowngrade).toBe(false);
    expect(registry.sent).toEqual([
      { windowId: 1, payload: expected },
      { windowId: 2, payload: expected },
    ]);
    expect(mocks.updater.downloadUpdate).not.toHaveBeenCalled();

    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await registry.invoke('updater:openDownload');
    expect(mocks.shell.openExternal).toHaveBeenCalledWith(expected.downloadUrl);
    await expect(registry.invoke('updater:install')).rejects.toThrow('No update is ready');
    expect(mocks.updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('on signed macOS downloads, then installs when asked', async () => {
    setPlatform('darwin');
    mocks.updater.autoDownload = false;
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, {
      isEnabled: () => true,
      macSigned: () => Promise.resolve(true),
    });
    await registry.invoke('updater:check');
    expect(controller.mode).toBe('auto');
    expect(mocks.updater.autoDownload).toBe(true);
    expect(mocks.updater.autoInstallOnAppQuit).toBe(true);
    mocks.updater.emit('update-downloaded', { version: '0.0.2' });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await registry.invoke('updater:install');
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('on macOS treats a failed signature check as unsigned', async () => {
    setPlatform('darwin');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, {
      isEnabled: () => true,
      macSigned: () => Promise.reject(new Error('codesign missing')),
    });
    await registry.invoke('updater:check');
    expect(controller.mode).toBe('notify');
    expect(mocks.updater.autoDownload).toBe(false);
  });

  it('on macOS checks the signature once, after the startup delay', async () => {
    vi.useFakeTimers();
    setPlatform('darwin');
    const macSigned = vi.fn(unsigned);
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, { isEnabled: () => true, macSigned });
    controller.start();
    expect(macSigned).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS - 1);
    expect(macSigned).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(macSigned).toHaveBeenCalledTimes(1);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await registry.invoke('updater:check');
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(3);
    expect(macSigned).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it('on .deb or .rpm installs only notifies', () => {
    setPlatform('linux');
    const controller = setupUpdater(new FakeRegistry(), windows, { isEnabled: () => true });
    expect(controller.mode).toBe('notify');
    expect(mocks.updater.autoDownload).toBe(false);
  });

  it('on Windows downloads, then installs when asked', async () => {
    setPlatform('win32');
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => true });
    expect(mocks.updater.autoDownload).toBe(true);
    expect(mocks.updater.autoInstallOnAppQuit).toBe(true);

    await expect(registry.invoke('updater:install')).rejects.toThrow('No update is ready');
    mocks.updater.emit('update-available', { version: '0.0.2' });
    expect(registry.sent.at(-1)?.payload).toEqual({ state: 'downloading', percent: 0 });
    mocks.updater.emit('download-progress', { percent: 42 });
    expect(registry.sent.at(-1)?.payload).toEqual({ state: 'downloading', percent: 42 });
    mocks.updater.emit('update-downloaded', { version: '0.0.2' });
    expect(registry.sent.at(-1)?.payload).toEqual({ state: 'ready', version: '0.0.2' });
    await expect(registry.invoke('updater:openDownload')).rejects.toThrow('No download page');

    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await registry.invoke('updater:install');
    expect(mocks.updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it('on AppImage downloads', () => {
    setPlatform('linux');
    process.env['APPIMAGE'] = '/tmp/Boafodesk.AppImage';
    const controller = setupUpdater(new FakeRegistry(), windows, { isEnabled: () => true });
    expect(controller.mode).toBe('auto');
  });

  it('turns errors into a short status instead of throwing', async () => {
    setPlatform('win32');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => true });
    mocks.updater.checkForUpdates.mockRejectedValue(new Error('net::ERR_FAILED\nstack...'));
    await expect(registry.invoke('updater:check')).resolves.toEqual({
      state: 'error',
      message: 'net::ERR_FAILED',
    });
    mocks.updater.emit('error', new Error('sha512 checksum mismatch'));
    expect(registry.sent.at(-1)?.payload).toEqual({
      state: 'error',
      message: 'sha512 checksum mismatch',
    });
  });

  it('checks after the startup delay and every 6 hours, and stops on shutdown', async () => {
    vi.useFakeTimers();
    setPlatform('win32');
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, { isEnabled: () => true });
    controller.start();
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2);
    for (const listener of registry.shutdown) await listener();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('returns the current status to a window that asks later', async () => {
    setPlatform('darwin');
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => true, macSigned: unsigned });
    mocks.updater.emit('update-available', { version: '0.0.2' });
    await expect(registry.invoke('updater:getStatus')).resolves.toEqual(
      expect.objectContaining({ state: 'available', version: '0.0.2' }),
    );
  });
});
