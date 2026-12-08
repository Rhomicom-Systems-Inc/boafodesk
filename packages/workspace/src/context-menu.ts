import type {
  ContextMenuItem,
  ContextMenuItemSpec,
  ContextMenuRequest,
  ContextMenuResult,
  InvokeRequest,
  InvokeResponse,
} from '@boafodesk/contracts';

/** Asks main to show a menu: the menu:popup channel. */
export type PopupMenu = (
  request: InvokeRequest<'menu:popup'>,
) => Promise<InvokeResponse<'menu:popup'>>;

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
]);

/** True for a text field: a text input, a textarea or editable content. */
export function isEditableTarget(target: Element | null): boolean {
  if (!target) return false;
  if (target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled;
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(target.type) && !target.readOnly && !target.disabled;
  }
  return target instanceof HTMLElement && target.isContentEditable === true;
}

/** The items as they cross IPC, and the run() of each item by id. */
export function toSpecs(items: readonly ContextMenuItem[]): {
  specs: ContextMenuItemSpec[];
  actions: Map<string, () => void | Promise<void>>;
} {
  const actions = new Map<string, () => void | Promise<void>>();
  const convert = (list: readonly ContextMenuItem[]): ContextMenuItemSpec[] =>
    list.map((item): ContextMenuItemSpec => {
      if (item.type === 'separator') return { type: 'separator' };
      if (item.run && !item.role && !item.submenu && !actions.has(item.id)) {
        actions.set(item.id, item.run);
      }
      return {
        type: 'item',
        id: item.id,
        label: item.label,
        ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
        ...(item.checked !== undefined ? { checked: item.checked } : {}),
        ...(item.accelerator !== undefined ? { accelerator: item.accelerator } : {}),
        ...(item.role !== undefined ? { role: item.role } : {}),
        ...(item.submenu ? { submenu: convert(item.submenu) } : {}),
      };
    });
  return { specs: convert(items), actions };
}

/** What to do with a contextmenu event, given what the pane asked for. */
export type MenuPlan =
  /** Leave the event to Chromium, which asks main for the edit menu. */
  | { readonly kind: 'native' }
  /** Cancel the event and show nothing. */
  | { readonly kind: 'none' }
  /** Cancel the event and show these items, with the edit items after them when edit is set. */
  | { readonly kind: 'popup'; readonly items: readonly ContextMenuItem[]; readonly edit: boolean };

/**
 * Turns a pane's answer into a plan. Main's edit menu is only reachable from a
 * mouse event or a key Chromium turns into one; for `keyboardOnly` (Shift+F10
 * on macOS, where Chromium raises no event) 'edit' becomes a popup of the
 * edit items over a text field, and nothing elsewhere.
 */
export function planMenu(
  result: ContextMenuResult,
  target: Element | null,
  keyboardOnly: boolean,
): MenuPlan {
  if (result === null) return { kind: 'none' };
  if (result === 'edit') {
    if (!keyboardOnly) return { kind: 'native' };
    return isEditableTarget(target) ? { kind: 'popup', items: [], edit: true } : { kind: 'none' };
  }
  if ('edit' in result) return { kind: 'popup', items: result.items, edit: true };
  return result.length > 0 ? { kind: 'popup', items: result, edit: false } : { kind: 'none' };
}

/** Shows the items through main, then runs the picked item's run(). */
export async function showMenu(
  popup: PopupMenu,
  items: readonly ContextMenuItem[],
  edit: boolean,
  x: number,
  y: number,
): Promise<void> {
  const { specs, actions } = toSpecs(items);
  const { id } = await popup({
    items: specs,
    x: Math.max(0, x),
    y: Math.max(0, y),
    ...(edit ? { edit: true } : {}),
  });
  if (id === null) return;
  await actions.get(id)?.();
}

/** Where a keyboard menu opens: at the caret in a text field, else at the element's top left. */
export function keyboardPoint(target: Element): { x: number; y: number } {
  const selection = target.ownerDocument.getSelection();
  if (selection && selection.rangeCount > 0 && target.contains(selection.anchorNode)) {
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) return { x: rect.left, y: rect.bottom };
  }
  const rect = target.getBoundingClientRect();
  return {
    x: rect.left + Math.min(16, rect.width / 2),
    y: rect.top + Math.min(16, rect.height / 2),
  };
}

export interface ContextMenuOptions {
  /** The pane's answer for a point. */
  resolve(request: ContextMenuRequest): ContextMenuResult;
  popup: PopupMenu;
  /** macOS raises no contextmenu event for Shift+F10, so the pane handles the key itself. */
  isMac: boolean;
  onError(error: unknown): void;
}

/** How long after a menu key a contextmenu event counts as coming from the keyboard. */
const KEY_WINDOW_MS = 1000;

function isMenuKey(event: KeyboardEvent): boolean {
  return event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
}

/**
 * Handles right-clicks and the menu keys in an element. A contextmenu event a
 * part of the pane already cancelled is left alone.
 */
export function installContextMenu(element: HTMLElement, options: ContextMenuOptions): () => void {
  let menuKeyAt = -Infinity;

  const open = (plan: MenuPlan, x: number, y: number): void => {
    if (plan.kind !== 'popup') return;
    showMenu(options.popup, plan.items, plan.edit, x, y).catch(options.onError);
  };

  const ask = (request: ContextMenuRequest): ContextMenuResult | undefined => {
    try {
      return options.resolve(request);
    } catch (error) {
      options.onError(error);
      return undefined;
    }
  };

  const onContextMenu = (event: MouseEvent): void => {
    if (event.defaultPrevented) return;
    const keyboard = event.timeStamp - menuKeyAt < KEY_WINDOW_MS;
    menuKeyAt = -Infinity;
    const target = event.target instanceof Element ? event.target : null;
    const result = ask({
      target,
      x: event.clientX,
      y: event.clientY,
      source: keyboard ? 'keyboard' : 'mouse',
      shiftKey: event.shiftKey,
    });
    if (result === undefined) return;
    const plan = planMenu(result, target, false);
    if (plan.kind === 'native') return;
    event.preventDefault();
    open(plan, event.clientX, event.clientY);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isMenuKey(event)) return;
    if (!options.isMac) {
      // Chromium turns the key into a contextmenu event; remember it came from the keyboard.
      menuKeyAt = event.timeStamp;
      return;
    }
    const target =
      element.ownerDocument.activeElement instanceof Element &&
      element.contains(element.ownerDocument.activeElement)
        ? element.ownerDocument.activeElement
        : element;
    const { x, y } = keyboardPoint(target);
    const result = ask({ target, x, y, source: 'keyboard', shiftKey: event.shiftKey });
    if (result === undefined) return;
    const plan = planMenu(result, target, true);
    if (plan.kind !== 'popup') return;
    event.preventDefault();
    event.stopPropagation();
    open(plan, x, y);
  };

  element.addEventListener('contextmenu', onContextMenu);
  // Capture, so the key reaches the menu before an editor or terminal in the pane uses it.
  element.addEventListener('keydown', onKeyDown, true);
  return () => {
    element.removeEventListener('contextmenu', onContextMenu);
    element.removeEventListener('keydown', onKeyDown, true);
  };
}
