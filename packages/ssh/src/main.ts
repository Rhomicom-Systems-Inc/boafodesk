import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, type OpenDialogOptions } from 'electron';
import type { MainModule, MainRegistry } from '@boafodesk/contracts';
import * as config from './config';
import { configContext } from './main/environment';
import { RemoteHostClient } from './main/host-client';
import { registerSshMain } from './main/ssh-main';
import { autoReconnectSetting } from './renderer/settings';

/** known_hosts files every host is checked against, besides Boafodesk's own. */
function sharedKnownHosts(home: string): string[] {
  const files = [join(home, '.ssh', 'known_hosts')];
  if (process.platform === 'win32') {
    const programData = process.env['ProgramData'];
    if (programData) files.push(join(programData, 'ssh', 'ssh_known_hosts'));
  } else {
    files.push('/etc/ssh/ssh_known_hosts');
  }
  return files;
}

/** Shows an open dialog attached to the window. The first path, or null if cancelled. */
async function pickPath(windowId: number, options: OpenDialogOptions): Promise<string | null> {
  const win = BrowserWindow.fromId(windowId);
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function registerSsh(registry: MainRegistry): void {
  // Main validates settings:set, so it needs the same definition as the renderer.
  registry.registerSetting(autoReconnectSetting);
  const home = homedir();
  registerSshMain(registry, {
    userData: app.getPath('userData'),
    homedir: home,
    parser: config,
    configContext: configContext(home),
    sharedKnownHosts: sharedKnownHosts(home),
    platform: process.platform,
    env: process.env,
    startHost(onEvent, onCrash) {
      const client = new RemoteHostClient(join(__dirname, 'remote-host.js'), onEvent, onCrash);
      client.start();
      return client;
    },
    broadcastProfilesChanged() {
      for (const win of BrowserWindow.getAllWindows()) {
        registry.send(win.id, 'ssh:profilesChanged', {});
      }
    },
    pickFolder: (windowId) =>
      pickPath(windowId, { properties: ['openDirectory', 'createDirectory'] }),
    pickKeyFile: (windowId) => pickPath(windowId, { properties: ['openFile', 'showHiddenFiles'] }),
    onWindowClosed(listener) {
      // A tab moving between windows attaches from the target window. If the
      // source window closes first, its connections wait a short time for that.
      app.on('browser-window-created', (_event, win) => {
        const windowId = win.id;
        win.once('closed', () => listener(windowId));
      });
    },
  });
}

export const mainModule: MainModule = {
  id: 'ssh',
  register: registerSsh,
};
