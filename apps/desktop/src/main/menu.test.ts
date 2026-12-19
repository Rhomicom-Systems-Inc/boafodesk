import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: {}, BrowserWindow: {} }));

import type { MenuItemConstructorOptions } from 'electron';
import type { MenuToShow } from './context-menu';
import { menuTemplate as buildTemplate, setupAppMenuPopup, type MenuActions } from './menu';
import { FakeRegistry, FakeWindows } from './window-test-fakes';

const noActions: MenuActions = {
  mergeAllWindows: () => {},
  runCommand: () => {},
  recentFiles: () => [],
  openRecent: () => {},
  clearRecent: () => {},
  hasWindow: () => true,
};

type Click = (item: unknown, win: { id: number } | undefined) => void;
const menuTemplate = (platform: NodeJS.Platform, isPackaged: boolean, actions = noActions) =>
  buildTemplate(platform, isPackaged, actions);

function flatten(items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu as MenuItemConstructorOptions[]) : []),
  ]);
}

describe('menuTemplate', () => {
  const platforms: NodeJS.Platform[] = ['darwin', 'win32', 'linux'];

  it.each(platforms)('leaves CmdOrCtrl+W to the renderer on %s', (platform) => {
    for (const isPackaged of [true, false]) {
      const items = flatten(menuTemplate(platform, isPackaged));
      expect(items.some((item) => item.role === 'close')).toBe(false);
      // The window role without a submenu adds a Close item of its own.
      expect(items.some((item) => item.role === 'window' && !Array.isArray(item.submenu))).toBe(
        false,
      );
      // Shortcut text only, never a registered key: the renderer handles the keys.
      const withKeys = items.filter((item) => item.accelerator !== undefined);
      if (platform === 'darwin') expect(withKeys).toEqual([]);
      else {
        expect(withKeys.length).toBeGreaterThan(0);
        expect(withKeys.every((item) => item.registerAccelerator === false)).toBe(true);
      }
    }
  });

  it('keeps developer tools out of packaged builds', () => {
    for (const platform of platforms) {
      const roles = flatten(menuTemplate(platform, true)).map((item) => item.role);
      expect(roles).not.toContain('toggleDevTools');
      expect(roles).not.toContain('reload');
      expect(flatten(menuTemplate(platform, false)).map((item) => item.role)).toContain(
        'toggleDevTools',
      );
    }
  });

  it('keeps the edit roles so copy and paste work in every field', () => {
    for (const platform of platforms) {
      expect(menuTemplate(platform, true).map((item) => item.role)).toContain('editMenu');
    }
  });

  it.each(platforms)('offers Merge all windows in a Window menu on %s', (platform) => {
    const mergeAllWindows = vi.fn();
    const template = menuTemplate(platform, true, { ...noActions, mergeAllWindows });
    const windowMenu = template.find((item) => item.role === 'window');
    const merge = flatten(windowMenu ? [windowMenu] : []).find(
      (item) => item.id === 'merge-all-windows',
    );
    expect(merge?.label).toMatch(/^Merge all windows$/i);
    const click = merge?.click as unknown as (
      item: unknown,
      win: { id: number } | undefined,
    ) => void;
    click({}, { id: 7 });
    expect(mergeAllWindows).toHaveBeenCalledWith(7);
  });

  it.each(platforms)('offers Settings and Check for updates on %s', (platform) => {
    const runCommand = vi.fn();
    const items = flatten(menuTemplate(platform, true, { ...noActions, runCommand }));
    const click = (id: string): void => {
      const item = items.find((candidate) => candidate.id === id);
      expect(item?.label).toBeTruthy();
      (item?.click as unknown as (item: unknown, win: { id: number } | undefined) => void)(
        {},
        id === 'settings' ? { id: 3 } : undefined,
      );
    };
    click('settings');
    click('check-for-updates');
    expect(runCommand.mock.calls).toEqual([
      [3, 'settings.open'],
      [undefined, 'updater.check'],
    ]);
  });

  it.each(platforms)('runs every File menu command in the clicked window on %s', (platform) => {
    const runCommand = vi.fn();
    const template = menuTemplate(platform, true, { ...noActions, runCommand });
    const fileMenu = template[platform === 'darwin' ? 1 : 0];
    expect(fileMenu?.role).toBe('fileMenu');
    const fileSubmenu = fileMenu?.submenu as MenuItemConstructorOptions[];
    const newItem = fileSubmenu.find((item) => item.id === 'new');
    expect(newItem?.label).toBe('New');
    const newSubmenu = newItem?.submenu as MenuItemConstructorOptions[];
    expect(newSubmenu.filter((item) => item.type !== 'separator').map((item) => item.id)).toEqual([
      'new-markdown',
      'new-code',
      'new-terminal',
      'new-ssh-profile',
      'new-transfer',
      'new-vnc',
      'new-api-request',
      'new-api-spec',
      'new-speed',
      'new-scanner',
      'new-net-tools',
    ]);
    const items = flatten(template);
    const ids = [
      'new-markdown',
      'new-code',
      'new-terminal',
      'new-ssh-profile',
      'new-transfer',
      'new-vnc',
      'new-api-request',
      'new-api-spec',
      'new-speed',
      'new-scanner',
      'new-net-tools',
      'open-file',
      'add-project-folder',
      'connect-to',
      'ssh-quick-connect',
      'save',
      'save-as',
      'save-all',
      'close-tab',
    ];
    for (const id of ids)
      (items.find((item) => item.id === id)?.click as unknown as Click)({}, { id: 4 });
    expect(runCommand.mock.calls).toEqual([
      [4, 'workspace.newMarkdown'],
      [4, 'workspace.newCode'],
      [4, 'terminal.new'],
      [4, 'ssh.newProfile'],
      [4, 'transfer.newTab'],
      [4, 'vnc.newTab'],
      [4, 'apiclient.newRequest'],
      [4, 'apiclient.newSpec'],
      [4, 'speed.openDashboard'],
      [4, 'netscan.open'],
      [4, 'netscan.openNetTools'],
      [4, 'workspace.openFile'],
      [4, 'workspace.addProjectFolder'],
      [4, 'workspace.connectTo'],
      [4, 'ssh.quickConnect'],
      [4, 'workspace.save'],
      [4, 'workspace.saveAs'],
      [4, 'workspace.saveAll'],
      [4, 'workspace.closeTab'],
    ]);
  });

  it('lists recently opened files and clears them', () => {
    const openRecent = vi.fn();
    const clearRecent = vi.fn();
    const recentFiles = () => [
      { id: 'b', path: '/docs/b.md', name: 'b.md' },
      { id: 'a', path: '/docs/a.txt', name: 'a.txt' },
    ];
    const items = flatten(
      menuTemplate('linux', true, { ...noActions, recentFiles, openRecent, clearRecent }),
    );
    const submenu = items.find((item) => item.id === 'open-recent')
      ?.submenu as MenuItemConstructorOptions[];
    expect(submenu.map((item) => item.label ?? item.type)).toEqual([
      '/docs/b.md',
      '/docs/a.txt',
      'separator',
      'Clear recently opened',
    ]);
    (submenu[1]?.click as unknown as Click)({}, { id: 2 });
    expect(openRecent).toHaveBeenCalledWith(2, 'a');
    (submenu[3]?.click as unknown as Click)({}, undefined);
    expect(clearRecent).toHaveBeenCalledOnce();
  });

  it('gives macOS File menu shortcuts only while no window is open', () => {
    const closedItems = flatten(
      menuTemplate('darwin', true, { ...noActions, hasWindow: () => false }),
    );
    const keyed = closedItems.filter((item) => item.accelerator !== undefined);
    expect(keyed.map((item) => [item.id, item.accelerator])).toEqual([
      ['new-markdown', 'CmdOrCtrl+N'],
      ['new-terminal', 'Ctrl+Shift+`'],
      ['new-transfer', 'CmdOrCtrl+Alt+T'],
      ['open-file', 'CmdOrCtrl+O'],
      ['ssh-quick-connect', 'CmdOrCtrl+Alt+K'],
      ['save', 'CmdOrCtrl+S'],
      ['save-as', 'CmdOrCtrl+Shift+S'],
      ['close-tab', 'CmdOrCtrl+W'],
    ]);
    expect(keyed.some((item) => item.registerAccelerator === false)).toBe(false);

    const openItems = flatten(
      menuTemplate('darwin', true, { ...noActions, hasWindow: () => true }),
    );
    expect(openItems.filter((item) => item.accelerator !== undefined)).toEqual([]);
  });

  it('disables Clear when nothing was opened', () => {
    const items = flatten(menuTemplate('darwin', true));
    expect(items.find((item) => item.id === 'clear-recent')?.enabled).toBe(false);
  });
});

describe('setupAppMenuPopup', () => {
  function setup(
    platform: NodeJS.Platform,
    template: () => MenuItemConstructorOptions[] | null = () => menuTemplate(platform, true),
  ) {
    const registry = new FakeRegistry();
    const windows = new FakeWindows();
    const shown: MenuToShow[] = [];
    setupAppMenuPopup(
      registry.asRegistry(),
      windows,
      (menu) => {
        shown.push(menu);
        return Promise.resolve();
      },
      platform,
      template,
    );
    const win = windows.create();
    Object.assign(win.webContents, { getZoomFactor: () => 1.5 });
    return { registry, windows, shown, win };
  }

  it('shows the application menu at the zoomed point in the sender window', async () => {
    const { registry, shown, win } = setup('win32');
    await registry.invoke('menu:showApp', win.id, { x: 10.2, y: 32 });
    expect(shown).toHaveLength(1);
    expect(shown[0]?.window).toBe(win);
    expect(shown[0]?.contents).toBe(win.webContents);
    expect(shown[0]?.options).toEqual({ x: 15, y: 48 });
    const ids = flatten(shown[0]?.template ?? []).map((item) => item.id);
    expect(ids).toContain('open-file');
    expect(ids).toContain('save-as');
  });

  it('does nothing on macOS, where the menu is in the system menu bar', async () => {
    const { registry, shown, win } = setup('darwin');
    await registry.invoke('menu:showApp', win.id, { x: 0, y: 0 });
    expect(shown).toEqual([]);
  });

  it('does nothing before the menu is ready or for a closed window', async () => {
    const early = setup('win32', () => null);
    await early.registry.invoke('menu:showApp', early.win.id, { x: 0, y: 0 });
    expect(early.shown).toEqual([]);

    const closed = setup('win32');
    closed.win.close();
    await closed.registry.invoke('menu:showApp', closed.win.id, { x: 0, y: 0 });
    expect(closed.shown).toEqual([]);
  });
});
