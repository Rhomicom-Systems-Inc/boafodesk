import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import type { MainRegistry, MenuCommandId, RecentFile } from '@boafodesk/contracts';
import type { ShowMenu } from './context-menu';
import type { WindowManager } from './windows';

/** What the menu's own items do. */
export interface MenuActions {
  /** Moves every window's tabs into the given window, or the first one when none has focus. */
  mergeAllWindows(windowId: number | undefined): void;
  /** Runs a renderer command in the given window, or the focused or first one. */
  runCommand(windowId: number | undefined, commandId: MenuCommandId): void;
  /** The recently opened files, newest first, for the Open recent submenu. */
  recentFiles(): readonly RecentFile[];
  /** Opens a recently opened file, by entry id, in the given window. */
  openRecent(windowId: number | undefined, id: string): void;
  clearRecent(): void;
  /** True while any window is open. */
  hasWindow(): boolean;
}

/**
 * The shortcut text File menu items show on Windows and Linux. The workbench
 * handles these keys (packages/workspace/src/commands.ts), so the menu only
 * displays them and never registers them. macOS cannot show a shortcut
 * without also running the item, and the key would then run the command
 * twice, so it shows them only while no window is open: then no workbench
 * sees the key and the menu runs the command (decision record 0029).
 */
const FILE_SHORTCUTS: Partial<Record<MenuCommandId, string>> = {
  'workspace.newMarkdown': 'CmdOrCtrl+N',
  'terminal.new': 'Ctrl+Shift+`',
  'transfer.newTab': 'CmdOrCtrl+Alt+T',
  'workspace.openFile': 'CmdOrCtrl+O',
  'ssh.quickConnect': 'CmdOrCtrl+Alt+K',
  'workspace.save': 'CmdOrCtrl+S',
  'workspace.saveAs': 'CmdOrCtrl+Shift+S',
  'workspace.closeTab': 'CmdOrCtrl+W',
};

/**
 * The application menu template. It holds standard roles, whose labels the
 * OS translates, plus Settings, Check for Updates and Merge All Windows.
 * Main has no translations yet, so those labels are English, like the crash
 * dialog's. Workbench shortcuts (save, close tab, settings, toggle sidebar
 * and so on) are handled in the renderer, so the menu must not claim their
 * keys: File menu items show theirs unregistered on Windows and Linux, and on
 * macOS only while no window is open. There is no Close Window item on
 * CmdOrCtrl+W, which closes the tab instead.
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
  const windowOpen = actions.hasWindow();
  const fileCommand = (
    id: string,
    label: string,
    commandId: MenuCommandId,
  ): MenuItemConstructorOptions => {
    const item = command(id, label, commandId);
    const accelerator = FILE_SHORTCUTS[commandId];
    if (accelerator === undefined) return item;
    if (mac) return windowOpen ? item : { ...item, accelerator };
    return { ...item, accelerator, registerAccelerator: false };
  };
  const recent = actions.recentFiles();
  const openRecent: MenuItemConstructorOptions = {
    id: 'open-recent',
    label: mac ? 'Open Recent' : 'Open recent',
    submenu: [
      ...recent.map((file): MenuItemConstructorOptions => ({
        id: `recent-${file.id}`,
        label: file.path,
        click: (_item, win) => actions.openRecent(win?.id, file.id),
      })),
      ...(recent.length > 0 ? [{ type: 'separator' } as const] : []),
      {
        id: 'clear-recent',
        label: mac ? 'Clear Menu' : 'Clear recently opened',
        enabled: recent.length > 0,
        click: () => actions.clearRecent(),
      },
    ],
  };
  const newSubmenu: MenuItemConstructorOptions = {
    id: 'new',
    label: 'New',
    submenu: [
      fileCommand('new-markdown', 'Markdown', 'workspace.newMarkdown'),
      fileCommand('new-code', mac ? 'Code File' : 'Code file', 'workspace.newCode'),
      { type: 'separator' },
      fileCommand('new-terminal', 'Terminal', 'terminal.new'),
      fileCommand('new-ssh-profile', mac ? 'SSH Session' : 'SSH session', 'ssh.newProfile'),
      fileCommand('new-transfer', 'Transfer', 'transfer.newTab'),
      fileCommand('new-vnc', mac ? 'VNC Connection' : 'VNC connection', 'vnc.newTab'),
      { type: 'separator' },
      fileCommand('new-api-request', mac ? 'API Request' : 'API request', 'apiclient.newRequest'),
      fileCommand('new-api-spec', mac ? 'API Spec' : 'API spec', 'apiclient.newSpec'),
      { type: 'separator' },
      fileCommand('new-speed', mac ? 'Speed Dashboard' : 'Speed dashboard', 'speed.openDashboard'),
      fileCommand('new-scanner', 'IP Scanner', 'netscan.open'),
      fileCommand('new-net-tools', mac ? 'Network Tools' : 'Network tools', 'netscan.openNetTools'),
    ],
  };
  const fileItems: MenuItemConstructorOptions[] = [
    newSubmenu,
    { type: 'separator' },
    fileCommand('open-file', mac ? 'Open File…' : 'Open file...', 'workspace.openFile'),
    openRecent,
    fileCommand(
      'add-project-folder',
      mac ? 'Add Project Folder…' : 'Add project folder...',
      'workspace.addProjectFolder',
    ),
    { type: 'separator' },
    fileCommand('connect-to', mac ? 'Connect To…' : 'Connect to...', 'workspace.connectTo'),
    fileCommand(
      'ssh-quick-connect',
      mac ? 'SSH Quick Connect…' : 'SSH quick connect...',
      'ssh.quickConnect',
    ),
    { type: 'separator' },
    fileCommand('save', 'Save', 'workspace.save'),
    fileCommand('save-as', mac ? 'Save As…' : 'Save as...', 'workspace.saveAs'),
    fileCommand('save-all', mac ? 'Save All' : 'Save all', 'workspace.saveAll'),
    { type: 'separator' },
    fileCommand('close-tab', mac ? 'Close Tab' : 'Close tab', 'workspace.closeTab'),
  ];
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
          { role: 'fileMenu', submenu: fileItems },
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
          {
            role: 'fileMenu',
            submenu: [
              ...fileItems,
              { type: 'separator' },
              settings,
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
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

/**
 * menu:showApp: shows the application menu at a point in the sender's
 * window. Windows draws no menu bar under the app's own title bar, so the
 * title bar's menu button and F10 open it this way. `template` is null
 * until the menu is first installed. Nothing happens on macOS.
 */
export function setupAppMenuPopup(
  registry: MainRegistry,
  windows: Pick<WindowManager, 'get'>,
  show: ShowMenu,
  platform: NodeJS.Platform,
  template: () => MenuItemConstructorOptions[] | null,
): void {
  registry.handle('menu:showApp', async (request, sender) => {
    if (platform === 'darwin') return;
    const win = windows.get(sender.windowId);
    const items = template();
    if (!win || !items) return;
    // The page sends CSS pixels; the menu is placed in window pixels.
    const zoom = win.webContents.getZoomFactor();
    await show({
      template: items,
      contents: win.webContents,
      window: win,
      options: { x: Math.round(request.x * zoom), y: Math.round(request.y * zoom) },
    });
  });
}
