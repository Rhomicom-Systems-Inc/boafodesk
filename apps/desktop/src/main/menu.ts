import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';

/** What the menu's own items do. */
export interface MenuActions {
  /** Moves every window's tabs into the given window, or the first one when none has focus. */
  mergeAllWindows(windowId: number | undefined): void;
}

/**
 * The application menu template. It holds standard roles, whose labels the
 * OS translates, plus Merge All Windows. Main has no translations yet, so
 * that label is English, like the crash dialog's. Workbench shortcuts (save, close tab, toggle sidebar and
 * so on) are handled in the renderer, so the menu must not claim their keys:
 * in particular there is no Close Window item on CmdOrCtrl+W, which closes
 * the tab instead.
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
  const template: MenuItemConstructorOptions[] =
    platform === 'darwin'
      ? [
          { role: 'appMenu' },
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
          { role: 'fileMenu', submenu: [{ role: 'quit' }] },
          { role: 'editMenu' },
          { role: 'window', submenu: [{ role: 'minimize' }, { type: 'separator' }, merge] },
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
