import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InvokeChannel,
  InvokeHandler,
  MainRegistry,
  UpdateStatus,
} from '@kentedesk/contracts';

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
  readUpdatesEnabled,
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
  registerMigrations(): void {}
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
});

afterEach(() => {
  setPlatform(originalPlatform);
  vi.useRealTimers();
});

describe('updateMode', () => {
  const base = { isPackaged: true, enabled: true, appImagePath: undefined };

  it('downloads on Windows and AppImage', () => {
    expect(updateMode({ ...base, platform: 'win32' })).toBe('auto');
    expect(updateMode({ ...base, platform: 'linux', appImagePath: '/tmp/K.AppImage' })).toBe(
      'auto',
    );
  });

  it('only notifies on macOS and on .deb or .rpm installs', () => {
    expect(updateMode({ ...base, platform: 'darwin' })).toBe('notify');
    expect(updateMode({ ...base, platform: 'linux' })).toBe('notify');
  });

  it('is off when not packaged, turned off, or on other platforms', () => {
    expect(updateMode({ ...base, platform: 'win32', isPackaged: false })).toBe('off');
    expect(updateMode({ ...base, platform: 'darwin', enabled: false })).toBe('off');
    expect(updateMode({ ...base, platform: 'freebsd' })).toBe('off');
  });
});

describe('releasePageUrl', () => {
  it('links to the GitHub release tag', () => {
    expect(releasePageUrl('0.0.2')).toBe(
      'https://github.com/Rhomicom-Systems-Inc/kentedesk/releases/tag/v0.0.2',
    );
    expect(releasePageUrl('1.2.3-beta.1')).toBe(
      'https://github.com/Rhomicom-Systems-Inc/kentedesk/releases/tag/v1.2.3-beta.1',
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
    'http://github.com/Rhomicom-Systems-Inc/kentedesk/releases',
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

describe('readUpdatesEnabled', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kd-updater-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('defaults to true when the file or key is missing', () => {
    expect(readUpdatesEnabled(dir)).toBe(true);
    writeFileSync(join(dir, 'settings.json'), '{}');
    expect(readUpdatesEnabled(dir)).toBe(true);
  });

  it('reads false', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ 'updates.enabled': false }));
    expect(readUpdatesEnabled(dir)).toBe(false);
  });

  it('treats bad JSON or a non-boolean as enabled', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    writeFileSync(join(dir, 'settings.json'), '{oops');
    expect(readUpdatesEnabled(dir)).toBe(true);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ 'updates.enabled': 'no' }));
    expect(readUpdatesEnabled(dir)).toBe(true);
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
      'updater:install',
      'updater:openDownload',
    ]);
    await expect(registry.invoke('updater:check')).resolves.toEqual({ state: 'idle' });
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('never checks when the setting is off', async () => {
    setPlatform('darwin');
    const registry = new FakeRegistry();
    const controller = setupUpdater(registry, windows, { isEnabled: () => false });
    expect(controller.mode).toBe('off');
    await registry.invoke('updater:check');
    expect(mocks.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('on macOS reports the release page and never downloads', async () => {
    setPlatform('darwin');
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => true });
    expect(mocks.updater.autoDownload).toBe(false);
    expect(mocks.updater.autoInstallOnAppQuit).toBe(false);
    expect(mocks.updater.allowPrerelease).toBe(false);
    expect(mocks.updater.allowDowngrade).toBe(false);

    mocks.updater.checkForUpdates.mockImplementation(async () => {
      mocks.updater.emit('update-available', { version: '0.0.2' });
      return null;
    });
    const expected: UpdateStatus = {
      state: 'available',
      version: '0.0.2',
      downloadUrl: 'https://github.com/Rhomicom-Systems-Inc/kentedesk/releases/tag/v0.0.2',
    };
    await expect(registry.invoke('updater:check')).resolves.toEqual(expected);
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
    process.env['APPIMAGE'] = '/tmp/Kentedesk.AppImage';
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

  it('sends the current status to a window that loads later', () => {
    setPlatform('darwin');
    const registry = new FakeRegistry();
    setupUpdater(registry, windows, { isEnabled: () => true });
    mocks.updater.emit('update-available', { version: '0.0.2' });
    const contents = new EventEmitter();
    mocks.app.emit('browser-window-created', {}, { id: 7, webContents: contents });
    contents.emit('did-finish-load');
    expect(registry.sent.at(-1)).toEqual({
      windowId: 7,
      payload: expect.objectContaining({ state: 'available', version: '0.0.2' }),
    });
  });
});
