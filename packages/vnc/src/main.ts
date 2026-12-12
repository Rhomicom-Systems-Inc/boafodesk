import { app, BrowserWindow, clipboard, MessageChannelMain } from 'electron';
import type { MainModule, MainRegistry } from '@boafodesk/contracts';
import { registerVncMain } from './main/vnc-main';

function registerVnc(registry: MainRegistry): void {
  registerVncMain(registry, {
    userData: app.getPath('userData'),
    broadcastProfilesChanged() {
      for (const win of BrowserWindow.getAllWindows()) {
        registry.send(win.id, 'vnc:profilesChanged', {});
      }
    },
    onWindowClosed(listener) {
      // A tab moving between windows attaches from the target window. If the
      // source window closes first, its sessions wait a short time for that.
      app.on('browser-window-created', (_event, win) => {
        const windowId = win.id;
        win.once('closed', () => listener(windowId));
      });
    },
    createChannel: () => new MessageChannelMain(),
    clipboard,
  });
}

/** VNC profiles and sessions: opens sessions in the remote-host process and hands ports to tabs. */
export const mainModule: MainModule = {
  id: 'vnc',
  register: registerVnc,
};
