import type {
  BrowserWindow,
  ContextMenuParams,
  MenuItemConstructorOptions,
  PopupOptions,
  WebContents,
} from 'electron';
import {
  CONTEXT_MENU_ROLES,
  type ContextMenuItemSpec,
  type ContextMenuRole,
  type MainRegistry,
} from '@boafodesk/contracts';
import type { WindowManager } from './windows';

/**
 * Main has no translation system and the app ships English only, so the one
 * label main writes itself lives here. The edit items use the role labels
 * Electron provides, and spelling suggestions are the words themselves.
 */
const ADD_TO_DICTIONARY = 'Add to dictionary';

/** The part of Electron's Menu that builds a menu to show. */
export interface MenuFactory {
  buildFromTemplate(template: MenuItemConstructorOptions[]): {
    popup(options: PopupOptions): void;
  };
}

/** A menu to show over a window. */
export interface MenuToShow {
  readonly template: MenuItemConstructorOptions[];
  readonly contents: WebContents;
  readonly window: BrowserWindow;
  readonly options: Omit<PopupOptions, 'window' | 'callback'>;
}

/** Shows a menu. Resolves once it closed and a click that came with the close was handled. */
export type ShowMenu = (menu: MenuToShow) => Promise<void>;

/** Draws the menu with the OS. */
export function nativeShowMenu(factory: MenuFactory): ShowMenu {
  return ({ template, window, options }) =>
    new Promise((resolve) => {
      factory.buildFromTemplate(template).popup({
        ...options,
        window,
        // On some systems the click arrives after the close, so wait a tick for it.
        callback: () => setTimeout(resolve, 0),
      });
    });
}

/** What end-to-end tests see of the last menu and how they pick from it. */
export interface MenuTestDriver {
  /** The items of the open menu, or null when none is open. Submenus are flattened. */
  open(): { id?: string; label?: string; role?: string; enabled: boolean }[] | null;
  /** Picks the item with this id or role, as a click would. False if there is no such item. */
  choose(key: string): boolean;
  /** Closes the open menu without a choice. */
  dismiss(): void;
}

function flatten(items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu as MenuItemConstructorOptions[]) : []),
  ]);
}

function isEditRole(role: unknown): role is ContextMenuRole {
  return (CONTEXT_MENU_ROLES as readonly unknown[]).includes(role);
}

/**
 * For end-to-end tests, which cannot click a menu the OS draws: the menu is
 * kept instead of shown, and the test picks an item through the driver. A role
 * item runs the same web contents command the role would.
 */
export function recordingShowMenu(): { show: ShowMenu; driver: MenuTestDriver } {
  let current: { menu: MenuToShow; close(): void } | null = null;
  const close = (): void => {
    const open = current;
    current = null;
    open?.close();
  };
  const show: ShowMenu = (menu) =>
    new Promise((resolve) => {
      close();
      current = { menu, close: resolve };
    });
  const driver: MenuTestDriver = {
    open: () =>
      current
        ? flatten(current.menu.template)
            .filter((item) => item.type !== 'separator')
            .map((item) => ({
              ...(item.id !== undefined ? { id: item.id } : {}),
              ...(item.label !== undefined ? { label: item.label } : {}),
              ...(item.role !== undefined ? { role: item.role } : {}),
              enabled: item.enabled !== false,
            }))
        : null,
    choose(key) {
      if (!current) return false;
      const { contents, template } = current.menu;
      const item = flatten(template).find(
        (candidate) =>
          candidate.type !== 'separator' && (candidate.id === key || candidate.role === key),
      );
      if (!item || item.enabled === false) return false;
      if (isEditRole(item.role)) contents[item.role]();
      else (item.click as (() => void) | undefined)?.();
      close();
      return true;
    },
    dismiss: close,
  };
  return { show, driver };
}

/** Turns the items a renderer sent into a menu template. `choose` gets the id of a picked item. */
export function templateFromSpecs(
  specs: readonly ContextMenuItemSpec[],
  choose: (id: string) => void,
): MenuItemConstructorOptions[] {
  return specs.map((spec): MenuItemConstructorOptions => {
    if (spec.type === 'separator') return { type: 'separator' };
    const common: MenuItemConstructorOptions = {
      ...(spec.id !== undefined ? { id: spec.id } : {}),
      ...(spec.label !== undefined ? { label: spec.label } : {}),
      enabled: spec.enabled ?? true,
      // Shown only: the workbench handles the keys.
      ...(spec.accelerator !== undefined
        ? { accelerator: spec.accelerator, registerAccelerator: false }
        : {}),
    };
    if (spec.submenu) {
      return { ...common, submenu: templateFromSpecs(spec.submenu, choose) };
    }
    if (spec.role) return { ...common, role: spec.role };
    const id = spec.id;
    return {
      ...common,
      ...(spec.checked !== undefined ? { type: 'checkbox', checked: spec.checked } : {}),
      ...(id !== undefined ? { click: () => choose(id) } : { enabled: false }),
    };
  });
}

type EditFlags = Pick<
  ContextMenuParams['editFlags'],
  'canCut' | 'canCopy' | 'canPaste' | 'canSelectAll'
>;

/** Cut, copy, paste and select all, with the labels Electron gives the roles. */
export function editItems(flags?: EditFlags): MenuItemConstructorOptions[] {
  return [
    { role: 'cut', enabled: flags?.canCut ?? true },
    { role: 'copy', enabled: flags?.canCopy ?? true },
    { role: 'paste', enabled: flags?.canPaste ?? true },
    { type: 'separator' },
    { role: 'selectAll', enabled: flags?.canSelectAll ?? true },
  ];
}

/**
 * The menu for a right-click in a text field: spelling suggestions and "Add
 * to dictionary" for a misspelled word, then the edit items. Null where the
 * target is not editable, so no menu shows.
 */
export function editMenuTemplate(
  params: Pick<ContextMenuParams, 'isEditable' | 'misspelledWord' | 'dictionarySuggestions'> & {
    readonly editFlags: EditFlags;
  },
  contents: Pick<WebContents, 'replaceMisspelling' | 'session'>,
): MenuItemConstructorOptions[] | null {
  if (!params.isEditable) return null;
  const spelling: MenuItemConstructorOptions[] = params.dictionarySuggestions.map(
    (word, index) => ({
      id: `spelling.suggestion.${index}`,
      label: word,
      click: () => contents.replaceMisspelling(word),
    }),
  );
  const word = params.misspelledWord;
  if (word) {
    spelling.push({
      id: 'spelling.addToDictionary',
      label: ADD_TO_DICTIONARY,
      click: () => {
        contents.session.addWordToSpellCheckerDictionary(word);
      },
    });
  }
  return [
    ...spelling,
    ...(spelling.length > 0 ? [{ type: 'separator' as const }] : []),
    ...editItems(params.editFlags),
  ];
}

/**
 * Right-click menus. menu:popup shows a pane's menu at a point in the
 * sender's window and resolves with the id the user picked. Every app window
 * also shows the edit menu, with spelling suggestions, when Chromium reports a
 * right-click in a text field that the page left alone.
 */
export function setupContextMenus(
  registry: MainRegistry,
  windows: Pick<WindowManager, 'get' | 'onCreated'>,
  show: ShowMenu,
): void {
  registry.handle('menu:popup', async (request, sender) => {
    const win = windows.get(sender.windowId);
    if (!win) return { id: null };
    let chosen: string | null = null;
    // The router parsed the items with their schema. The handler's type is the
    // schema's input, which a recursive schema leaves as unknown.
    const items = request.items as readonly ContextMenuItemSpec[];
    const template = templateFromSpecs(items, (id) => {
      chosen = id;
    });
    if (request.edit) {
      if (template.length > 0) template.push({ type: 'separator' });
      template.push(...editItems());
    }
    if (template.length === 0) return { id: null };
    // The page sends CSS pixels; the menu is placed in window pixels.
    const zoom = win.webContents.getZoomFactor();
    await show({
      template,
      contents: win.webContents,
      window: win,
      options: { x: Math.round(request.x * zoom), y: Math.round(request.y * zoom) },
    });
    return { id: chosen };
  });

  windows.onCreated((win) => {
    const contents = win.webContents;
    contents.on('context-menu', (_event, params) => {
      const template = editMenuTemplate(params, contents);
      if (!template) return;
      // A mouse menu opens at the pointer. A keyboard menu opens where Chromium says.
      const keyboard = params.menuSourceType === 'keyboard';
      show({
        template,
        contents,
        window: win,
        options: {
          frame: params.frame ?? undefined,
          sourceType: params.menuSourceType,
          ...(keyboard ? { x: params.x, y: params.y } : {}),
        },
      }).catch((error: unknown) => console.error('Could not show the edit menu:', error));
    });
  });
}
