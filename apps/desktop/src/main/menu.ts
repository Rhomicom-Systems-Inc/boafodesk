import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import type { MenuCommandId } from '@boafodesk/contracts';

/** What the menu's own items do. */
export interface MenuActions {
  /** Moves every window's tabs into the given window, or the first one when none has focus. */
  mergeAllWindows(windowId: number | undefined): void;
  /** Runs a renderer command in the given window, or the focused or first one. */
  runCommand(windowId: number | undefined, commandId: MenuCommandId): void;
}

/**
 * The application menu template. It holds standard roles, whose labels the
 * OS translates, plus Settings, Check for Updates and Merge All Windows.
 * Main has no translations yet, so those labels are English, like the crash
 * dialog's. Workbench shortcuts (save, close tab, settings, toggle sidebar
 * and so on) are handled in the renderer, so the menu must not claim their
 * keys: its items carry no accelerators, and there is no Close Window item
 * on CmdOrCtrl+W, which closes the tab instead.
 */
export function menuTemplate(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  actions: MenuActions,
): MenuItemConstructorOptions[] {
  const merge: MenuItemConstructorOptions = {
    id: 'merge-all-windows',
    label: platform === 'darwin' ? 'Merge All Windows' : 'Merge all windows',
    click: (_item, win) => actions.mergeAllWindows(win?.id),
  };
  const command = (
    id: string,
    label: string,
    commandId: MenuCommandId,
  ): MenuItemConstructorOptions => ({
    id,
    label,
    click: (_item, win) => actions.runCommand(win?.id, commandId),
  });
  const mac = platform === 'darwin';
  const settings = command('settings', mac ? 'Settings…' : 'Settings', 'settings.open');
  const checkForUpdates = command(
    'check-for-updates',
    mac ? 'Check for Updates…' : 'Check for updates',
    'updater.check',
  );
  const template: MenuItemConstructorOptions[] =
    platform === 'darwin'
      ? [
          {
            role: 'appMenu',
            submenu: [
              { role: 'about' },
              checkForUpdates,
              { type: 'separator' },
              settings,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
          { role: 'editMenu' },
          {
            role: 'window',
            submenu: [
              { role: 'minimize' },
              { role: 'zoom' },
              { type: 'separator' },
              merge,
              { type: 'separator' },
              { role: 'front' },
            ],
          },
        ]
      : [
          { role: 'fileMenu', submenu: [settings, { type: 'separator' }, { role: 'quit' }] },
          { role: 'editMenu' },
          { role: 'window', submenu: [{ role: 'minimize' }, { type: 'separator' }, merge] },
          { role: 'help', submenu: [checkForUpdates] },
        ];
  if (!isPackaged) {
    template.push({
      label: 'Developer',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }],
    });
  }
  return template;
}

export function installMenu(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  actions: MenuActions,
): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(platform, isPackaged, actions)));
}

/** The window a menu item acts on: the one that has focus, else the first open one. */
export function menuTargetWindow(windowId: number | undefined): number | undefined {
  return windowId ?? BrowserWindow.getFocusedWindow()?.id ?? BrowserWindow.getAllWindows()[0]?.id;
}
