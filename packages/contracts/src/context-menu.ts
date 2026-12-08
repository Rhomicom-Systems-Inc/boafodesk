import { z } from 'zod';

/**
 * Right-click menus (M4.6). A pane's menu is shown by main as a native menu
 * (menu:popup), so the OS draws it and keeps it accessible. Text fields and
 * the editors use main's edit menu, which also carries spelling suggestions.
 */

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
      /** Runs in the renderer when the user picks the item. Ignored when the item has a submenu. */
      readonly run?: () => void | Promise<void>;
      readonly submenu?: readonly ContextMenuItem[];
    };

export interface ContextMenuRequest {
  /** The element the user right-clicked, or the focused element for the keyboard. */
  readonly target: Element | null;
  /** Window coordinates in CSS pixels. */
  readonly x: number;
  readonly y: number;
  /** 'keyboard' for Shift+F10 and the context menu key. */
  readonly source: 'mouse' | 'keyboard';
  readonly shiftKey: boolean;
}

/**
 * What TabInstance.contextMenu returns:
 * - items: show this menu (the workbench may add its own items after them),
 * - 'edit': show the standard edit menu (cut, copy, paste, select all, and
 *   spelling suggestions for a mouse click),
 * - null: show nothing and leave the event to the pane, e.g. a terminal
 *   program that uses the mouse.
 */
export type ContextMenuResult = readonly ContextMenuItem[] | 'edit' | null;

const MAX_MENU_DEPTH = 3;

/** What crosses IPC for one item: everything but run(). */
export interface ContextMenuItemSpec {
  readonly type: 'item' | 'separator';
  readonly id?: string;
  readonly label?: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly accelerator?: string;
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
  };
  return depth >= MAX_MENU_DEPTH
    ? z.object(base)
    : z.object({ ...base, submenu: z.array(itemSpecSchema(depth + 1)).max(64).optional() });
}

export const contextMenuItemSpecSchema = itemSpecSchema(1);
