import { z } from 'zod';

/**
 * Right-click menus (M4.6). A pane's menu is shown by main as a native menu
 * (menu:popup), so the OS draws it and keeps it accessible. Text fields and
 * the editors use main's edit menu, which also carries spelling suggestions.
 */

export const CONTEXT_MENU_ROLES = ['cut', 'copy', 'paste', 'selectAll'] as const;
export type ContextMenuRole = (typeof CONTEXT_MENU_ROLES)[number];

/** One entry of a menu a tab kind or the workbench builds. Labels are already translated. */
export type ContextMenuItem =
  | { readonly type: 'separator' }
  | {
      readonly type?: 'item';
      readonly id: string;
      readonly label: string;
      readonly enabled?: boolean;
      readonly checked?: boolean;
      /** Shown next to the label only, in Electron accelerator syntax. The workbench handles the keys. */
      readonly accelerator?: string;
      /**
       * A standard edit action that main runs on the focused element. The
       * renderer cannot read the clipboard, so copy and paste must use a role.
       * A paste role reaches the page as a DOM paste event. run() is ignored.
       */
      readonly role?: ContextMenuRole;
      /** Runs in the renderer when the user picks the item. Ignored when the item has a submenu. */
      readonly run?: () => void | Promise<void>;
      readonly submenu?: readonly ContextMenuItem[];
    };

export interface ContextMenuRequest {
  /** The element the user right-clicked, or the focused element for the keyboard. */
  readonly target: Element | null;
  /** Window coordinates in CSS pixels, as in MouseEvent.clientX and clientY. */
  readonly x: number;
  readonly y: number;
  /** 'keyboard' for Shift+F10 and the context menu key. */
  readonly source: 'mouse' | 'keyboard';
  readonly shiftKey: boolean;
}

/**
 * What TabInstance.contextMenu returns:
 * - items: show this menu (the workbench may add its own items after them),
 * - 'edit': show main's edit menu (cut, copy, paste, select all, and spelling
 *   suggestions where the target is misspelled). The DOM event is left to
 *   Chromium, which asks main for the menu,
 * - { edit: true, items }: these items, then the edit items,
 * - null: show no menu and leave the event to the pane, e.g. a terminal
 *   program that uses the mouse. The workbench still cancels the DOM event,
 *   so main does not show its edit menu over the pane.
 */
export type ContextMenuResult =
  | readonly ContextMenuItem[]
  | 'edit'
  | { readonly edit: true; readonly items: readonly ContextMenuItem[] }
  | null;

const MAX_MENU_DEPTH = 3;

/** What crosses IPC for one item: everything but run(). */
export interface ContextMenuItemSpec {
  readonly type: 'item' | 'separator';
  readonly id?: string;
  readonly label?: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly accelerator?: string;
  readonly role?: ContextMenuRole;
  readonly submenu?: readonly ContextMenuItemSpec[];
}

function itemSpecSchema(depth: number): z.ZodType<ContextMenuItemSpec> {
  const base = {
    type: z.enum(['item', 'separator']),
    id: z.string().min(1).max(128).optional(),
    label: z.string().max(256).optional(),
    enabled: z.boolean().optional(),
    checked: z.boolean().optional(),
    accelerator: z.string().max(64).optional(),
    role: z.enum(CONTEXT_MENU_ROLES).optional(),
  };
  return depth >= MAX_MENU_DEPTH
    ? z.object(base)
    : z.object({
        ...base,
        submenu: z
          .array(itemSpecSchema(depth + 1))
          .max(64)
          .optional(),
      });
}

export const contextMenuItemSpecSchema = itemSpecSchema(1);
