import { join } from 'node:path';
import type { MainModule } from '@boafodesk/contracts';
import { BufferStore } from './buffer-store';
import { RecentAddressStore, registerLinks } from './links-main';
import { SessionStore, type LoadResult } from './session-store';
import { SettingsFileStore, type SettingDefinitions } from './settings-store';
import { tabSettingDefinitions } from './tab-settings';

export { clampBounds } from './bounds';
export { BufferStore, collectBufferIds, isValidBufferId } from './buffer-store';
export { emptyWindow, SessionStore, type LoadResult } from './session-store';
export { SettingsFileStore, type SettingDefinitions } from './settings-store';
export {
  SESSION_VERSION,
  parseSessionFile,
  type Bounds,
  type SavedWindow,
  type SessionFile,
} from './session-schema';

export interface WorkspaceMainOptions {
  /** The app's user data folder. */
  readonly userDataDir: string;
  /** Settings registered in main (MainRegistry.registerSetting), read when needed. */
  readonly settingDefinitions: () => SettingDefinitions;
  /** Ids of the open windows, for settings:changed. */
  readonly windowIds: () => readonly number[];
}

export interface WorkspaceMain {
  readonly module: MainModule;
  readonly sessions: SessionStore;
  readonly buffers: BufferStore;
  readonly settings: SettingsFileStore;
  /** How reading session.json went. Set once the module has registered. */
  sessionLoad(): LoadResult | null;
}

/**
 * The workspace's main side: hot exit buffers, the session file and the
 * settings store. Window handling (bounds, close prompts, crash recovery)
 * needs Electron and lives in the desktop app, which uses these stores.
 */
export function createWorkspaceMain(options: WorkspaceMainOptions): WorkspaceMain {
  const buffers = new BufferStore({ backupDir: join(options.userDataDir, 'backups') });
  const sessions = new SessionStore({ file: join(options.userDataDir, 'session.json') });
  const settings = new SettingsFileStore({
    file: join(options.userDataDir, 'settings.json'),
    definitions: options.settingDefinitions,
  });
  const recentAddresses = new RecentAddressStore(
    join(options.userDataDir, 'recent-addresses.json'),
  );
  let loadResult: LoadResult | null = null;

  const module: MainModule = {
    id: 'workspace',
    async register(registry) {
      // Main validates settings:set with these, so they must match the renderer's.
      for (const setting of tabSettingDefinitions) registry.registerSetting(setting);
      registerLinks(registry, settings, recentAddresses);
      await Promise.all([settings.load(), buffers.load(), recentAddresses.load()]);
      loadResult = await sessions.load();
      // Only trust the session file for cleanup when it was read: a missing
      // or broken file must not cost the user their unsaved text.
      const sessionMtime = sessions.loadedMtimeMs;
      if (loadResult === 'loaded' && sessionMtime !== null) {
        await buffers.removeUnreferenced(sessions.referencedBufferIds(), sessionMtime);
      }

      registry.provide('settings', settings);
      settings.onAnyChange((key, value) => {
        for (const windowId of options.windowIds()) {
          registry.send(windowId, 'settings:changed', { key, value });
        }
      });

      registry.handle('buffer:get', (request) => buffers.get(request.bufferId));
      registry.handle('buffer:set', (request) => {
        buffers.set(request.bufferId, request.text, request.dirty);
      });
      registry.handle('buffer:delete', (request) => {
        buffers.delete(request.bufferId);
      });

      registry.handle('session:get', (_request, sender) => {
        return sessions.get(sender.windowId)?.session ?? null;
      });
      registry.handle('session:update', (request, sender) => {
        sessions.updateSession(sender.windowId, request);
      });

      registry.handle('settings:getAll', () => settings.getAll());
      registry.handle('settings:set', (request) => {
        settings.set(request.key, request.value);
      });

      registry.onShutdown(async () => {
        await Promise.all([sessions.flush(), buffers.flush(), settings.flush()]);
      });
    },
  };

  return { module, sessions, buffers, settings, sessionLoad: () => loadResult };
}
