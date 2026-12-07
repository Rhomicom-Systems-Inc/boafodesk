import { Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * The application menu template. It holds only standard roles, whose labels
 * the OS translates. Workbench shortcuts (save, close tab, toggle sidebar and
 * so on) are handled in the renderer, so the menu must not claim their keys:
 * in particular there is no Close Window item on CmdOrCtrl+W, which closes
 * the tab instead.
 */
export function menuTemplate(
  platform: NodeJS.Platform,
  isPackaged: boolean,
): MenuItemConstructorOptions[] {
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
              { role: 'front' },
            ],
          },
        ]
      : [{ role: 'fileMenu', submenu: [{ role: 'quit' }] }, { role: 'editMenu' }];
  if (!isPackaged) {
    template.push({
      label: 'Developer',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }],
    });
  }
  return template;
}

export function installMenu(platform: NodeJS.Platform, isPackaged: boolean): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(platform, isPackaged)));
}
