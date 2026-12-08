import type { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: {} }));

import type { BrowserWindow, MenuItemConstructorOptions, PopupOptions } from 'electron';
import {
  editMenuTemplate,
  nativeShowMenu,
  recordingShowMenu,
  setupContextMenus,
  templateFromSpecs,
  type MenuToShow,
  type ShowMenu,
} from './context-menu';
import { FakeRegistry, FakeWindows } from './window-test-fakes';

function click(item: MenuItemConstructorOptions | undefined): void {
  (item?.click as (() => void) | undefined)?.();
}

const flags = { canCut: false, canCopy: true, canPaste: true, canSelectAll: true };

describe('templateFromSpecs', () => {
  it('builds items, separators, checkboxes, roles and submenus', () => {
    const chosen: string[] = [];
    const template = templateFromSpecs(
      [
        { type: 'item', id: 'a', label: 'A', accelerator: 'CmdOrCtrl+W' },
        { type: 'separator' },
        { type: 'item', id: 'b', label: 'B', checked: true, enabled: false },
        { type: 'item', id: 'copy', label: 'Copy', role: 'copy' },
        {
          type: 'item',
          id: 'more',
          label: 'More',
          submenu: [{ type: 'item', id: 'c', label: 'C' }],
        },
      ],
      (id) => chosen.push(id),
    );
    expect(template[0]).toMatchObject({
      id: 'a',
      label: 'A',
      enabled: true,
      accelerator: 'CmdOrCtrl+W',
      registerAccelerator: false,
    });
    expect(template[1]).toEqual({ type: 'separator' });
    expect(template[2]).toMatchObject({ type: 'checkbox', checked: true, enabled: false });
    expect(template[3]).toMatchObject({ role: 'copy', label: 'Copy' });
    expect(template[3]?.click).toBeUndefined();
    const sub = template[4]?.submenu as MenuItemConstructorOptions[];
    expect(template[4]?.click).toBeUndefined();
    click(template[0]);
    click(sub[0]);
    expect(chosen).toEqual(['a', 'c']);
  });

  it('disables an item that has nothing to report', () => {
    const [item] = templateFromSpecs([{ type: 'item', label: 'Note' }], () => undefined);
    expect(item).toMatchObject({ label: 'Note', enabled: false });
    expect(item?.click).toBeUndefined();
  });
});

describe('editMenuTemplate', () => {
  const contents = () => ({
    replaceMisspelling: vi.fn(),
    session: { addWordToSpellCheckerDictionary: vi.fn(() => true) },
  });

  it('shows no menu outside a text field', () => {
    expect(
      editMenuTemplate(
        { isEditable: false, misspelledWord: '', dictionarySuggestions: [], editFlags: flags },
        contents() as never,
      ),
    ).toBeNull();
  });

  it('puts suggestions and Add to dictionary before the edit roles', () => {
    const fake = contents();
    const template = editMenuTemplate(
      {
        isEditable: true,
        misspelledWord: 'helo',
        dictionarySuggestions: ['hello', 'help'],
        editFlags: flags,
      },
      fake as never,
    );
    expect(template?.map((item) => item.label ?? item.role ?? item.type)).toEqual([
      'hello',
      'help',
      'Add to dictionary',
      'separator',
      'cut',
      'copy',
      'paste',
      'separator',
      'selectAll',
    ]);
    expect(template?.find((item) => item.role === 'cut')?.enabled).toBe(false);
    expect(template?.find((item) => item.role === 'copy')?.enabled).toBe(true);
    click(template?.[1]);
    expect(fake.replaceMisspelling).toHaveBeenCalledWith('help');
    click(template?.[2]);
    expect(fake.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith('helo');
  });

  it('shows only the edit roles for a word spelled right', () => {
    const template = editMenuTemplate(
      { isEditable: true, misspelledWord: '', dictionarySuggestions: [], editFlags: flags },
      contents() as never,
    );
    expect(template?.[0]?.role).toBe('cut');
  });
});

describe('nativeShowMenu', () => {
  it('waits a tick after the close for a late click', async () => {
    let popupOptions: PopupOptions | undefined;
    const factory = {
      buildFromTemplate: vi.fn(() => ({
        popup: (options: PopupOptions) => {
          popupOptions = options;
        },
      })),
    };
    const show = nativeShowMenu(factory);
    let clicked = false;
    const done = show({
      template: [],
      contents: {} as never,
      window: {} as BrowserWindow,
      options: { x: 3, y: 4 },
    }).then(() => clicked);
    expect(popupOptions).toMatchObject({ x: 3, y: 4 });
    popupOptions?.callback?.();
    clicked = true;
    await expect(done).resolves.toBe(true);
  });
});

function setup(show: ShowMenu) {
  const registry = new FakeRegistry();
  const windows = new FakeWindows();
  setupContextMenus(registry.asRegistry(), windows, show);
  const win = windows.create();
  Object.assign(win.webContents, { getZoomFactor: () => 1.5 });
  return { registry, win };
}

describe('setupContextMenus', () => {
  it('shows the items at the zoomed point and resolves with the chosen id', async () => {
    const shown: MenuToShow[] = [];
    const { registry, win } = setup((menu) => {
      shown.push(menu);
      click(menu.template.find((item) => item.id === 'b'));
      return Promise.resolve();
    });
    const result = await registry.invoke('menu:popup', win.id, {
      items: [
        { type: 'item', id: 'a', label: 'A' },
        { type: 'item', id: 'b', label: 'B' },
      ],
      x: 10.2,
      y: 20,
      edit: true,
    });
    expect(result).toEqual({ id: 'b' });
    expect(shown[0]?.options).toEqual({ x: 15, y: 30 });
    expect(shown[0]?.template.map((item) => item.id ?? item.role ?? item.type)).toEqual([
      'a',
      'b',
      'separator',
      'cut',
      'copy',
      'paste',
      'separator',
      'selectAll',
    ]);
  });

  it('resolves null when the menu closes without a choice', async () => {
    const { registry, win } = setup(() => Promise.resolve());
    await expect(
      registry.invoke('menu:popup', win.id, {
        items: [{ type: 'item', id: 'a', label: 'A' }],
        x: 0,
        y: 0,
      }),
    ).resolves.toEqual({ id: null });
  });

  it('shows the edit menu for a right-click in a text field', () => {
    const shown: MenuToShow[] = [];
    const { win } = setup((menu) => {
      shown.push(menu);
      return Promise.resolve();
    });
    const contents = win.webContents as unknown as EventEmitter;
    const params = {
      isEditable: false,
      misspelledWord: '',
      dictionarySuggestions: [],
      editFlags: flags,
      menuSourceType: 'mouse',
      frame: null,
      x: 1,
      y: 2,
    };
    contents.emit('context-menu', {}, params);
    expect(shown).toHaveLength(0);
    contents.emit('context-menu', {}, { ...params, isEditable: true });
    expect(shown).toHaveLength(1);
    expect(shown[0]?.options).toEqual({ sourceType: 'mouse' });
    contents.emit('context-menu', {}, { ...params, isEditable: true, menuSourceType: 'keyboard' });
    expect(shown[1]?.options).toEqual({ sourceType: 'keyboard', x: 1, y: 2 });
  });
});

describe('recordingShowMenu', () => {
  it('lets a test pick by id or role and runs the role on the page', async () => {
    const { show, driver } = recordingShowMenu();
    const copy = vi.fn();
    let picked = '';
    const closed = show({
      template: [
        { id: 'a', label: 'A', click: () => (picked = 'a') },
        { type: 'separator' },
        { role: 'copy', enabled: true },
      ],
      contents: { copy } as never,
      window: {} as BrowserWindow,
      options: {},
    });
    expect(driver.open()).toEqual([
      { id: 'a', label: 'A', enabled: true },
      { role: 'copy', enabled: true },
    ]);
    expect(driver.choose('copy')).toBe(true);
    await closed;
    expect(copy).toHaveBeenCalled();
    expect(driver.open()).toBeNull();
    expect(driver.choose('a')).toBe(false);
    expect(picked).toBe('');
  });

  it('closes the previous menu when another opens', async () => {
    const { show, driver } = recordingShowMenu();
    const menu = {
      template: [{ id: 'a', label: 'A' }],
      contents: {} as never,
      window: {} as BrowserWindow,
      options: {},
    };
    const first = show(menu);
    void show(menu);
    await first;
    driver.dismiss();
    expect(driver.open()).toBeNull();
  });
});
