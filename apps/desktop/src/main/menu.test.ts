import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: {}, BrowserWindow: {} }));

import type { MenuItemConstructorOptions } from 'electron';
import { menuTemplate as buildTemplate, type MenuActions } from './menu';

const noActions: MenuActions = { mergeAllWindows: () => {}, runCommand: () => {} };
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
      expect(items.some((item) => item.accelerator !== undefined)).toBe(false);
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
});
