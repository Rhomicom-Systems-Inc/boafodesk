import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: {} }));

import type { MenuItemConstructorOptions } from 'electron';
import { menuTemplate } from './menu';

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
});
