// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuItem, ContextMenuResult } from '@boafodesk/contracts';
import {
  installContextMenu,
  isEditableTarget,
  planMenu,
  showMenu,
  toSpecs,
  type PopupMenu,
} from './context-menu';

// jsdom has no layout, so ranges have no box of their own.
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

afterEach(() => {
  document.body.replaceChildren();
});

describe('isEditableTarget', () => {
  it('knows text fields from other elements', () => {
    const text = document.createElement('input');
    const box = document.createElement('input');
    box.type = 'checkbox';
    const readOnly = document.createElement('textarea');
    readOnly.readOnly = true;
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    // jsdom does not compute isContentEditable.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(isEditableTarget(text)).toBe(true);
    expect(isEditableTarget(document.createElement('textarea'))).toBe(true);
    expect(isEditableTarget(editable)).toBe(true);
    expect(isEditableTarget(box)).toBe(false);
    expect(isEditableTarget(readOnly)).toBe(false);
    expect(isEditableTarget(document.createElement('button'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe('toSpecs', () => {
  it('drops run() and keeps it by id, but not for roles or submenus', () => {
    const run = vi.fn();
    const items: ContextMenuItem[] = [
      { id: 'a', label: 'A', run, accelerator: 'CmdOrCtrl+W', enabled: false },
      { type: 'separator' },
      { id: 'copy', label: 'Copy', role: 'copy', run: vi.fn() },
      { id: 'sub', label: 'Sub', run: vi.fn(), submenu: [{ id: 'b', label: 'B', run }] },
    ];
    const { specs, actions } = toSpecs(items);
    expect(specs).toEqual([
      { type: 'item', id: 'a', label: 'A', accelerator: 'CmdOrCtrl+W', enabled: false },
      { type: 'separator' },
      { type: 'item', id: 'copy', label: 'Copy', role: 'copy' },
      { type: 'item', id: 'sub', label: 'Sub', submenu: [{ type: 'item', id: 'b', label: 'B' }] },
    ]);
    expect([...actions.keys()]).toEqual(['a', 'b']);
  });
});

describe('planMenu', () => {
  const field = (): Element => document.createElement('textarea');
  const items: ContextMenuItem[] = [{ id: 'a', label: 'A' }];

  it('maps each answer', () => {
    expect(planMenu(null, null, false)).toEqual({ kind: 'none' });
    expect(planMenu('edit', null, false)).toEqual({ kind: 'native' });
    expect(planMenu(items, null, false)).toEqual({ kind: 'popup', items, edit: false });
    expect(planMenu([], null, false)).toEqual({ kind: 'none' });
    expect(planMenu({ edit: true, items }, null, false)).toEqual({
      kind: 'popup',
      items,
      edit: true,
    });
  });

  it('turns edit into a popup for the macOS keyboard path', () => {
    expect(planMenu('edit', field(), true)).toEqual({ kind: 'popup', items: [], edit: true });
    expect(planMenu('edit', document.createElement('div'), true)).toEqual({ kind: 'none' });
  });
});

describe('showMenu', () => {
  it('runs the chosen item and nothing on a dismissed menu', async () => {
    const run = vi.fn();
    const popup = vi.fn<PopupMenu>(() => Promise.resolve({ id: 'a' }));
    await showMenu(popup, [{ id: 'a', label: 'A', run }], true, -4, 5);
    expect(popup).toHaveBeenCalledWith({
      items: [{ type: 'item', id: 'a', label: 'A' }],
      x: 0,
      y: 5,
      edit: true,
    });
    expect(run).toHaveBeenCalledTimes(1);
    popup.mockResolvedValueOnce({ id: null });
    await showMenu(popup, [{ id: 'a', label: 'A', run }], false, 0, 0);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

function contextMenuEvent(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 7,
    clientY: 9,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('installContextMenu', () => {
  function mount(result: ContextMenuResult, isMac = false) {
    const pane = document.createElement('div');
    const inner = document.createElement('span');
    const input = document.createElement('input');
    pane.append(inner, input);
    document.body.append(pane);
    const popup = vi.fn<PopupMenu>(() => Promise.resolve({ id: null }));
    const resolve = vi.fn(() => result);
    const cleanup = installContextMenu(pane, { resolve, popup, isMac, onError: vi.fn() });
    return { pane, inner, input, popup, resolve, cleanup };
  }

  it('cancels the event and pops the items at the pointer', () => {
    const { inner, popup, resolve } = mount([{ id: 'a', label: 'A' }]);
    const event = contextMenuEvent(inner, { shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(resolve).toHaveBeenCalledWith({
      target: inner,
      x: 7,
      y: 9,
      source: 'mouse',
      shiftKey: true,
    });
    expect(popup).toHaveBeenCalledWith(expect.objectContaining({ x: 7, y: 9 }));
  });

  it('leaves edit to Chromium and cancels null without a menu', () => {
    const edit = mount('edit');
    expect(contextMenuEvent(edit.input).defaultPrevented).toBe(false);
    expect(edit.popup).not.toHaveBeenCalled();
    edit.cleanup();
    const none = mount(null);
    expect(contextMenuEvent(none.inner).defaultPrevented).toBe(true);
    expect(none.popup).not.toHaveBeenCalled();
  });

  it('leaves an event a part of the pane already cancelled', () => {
    const { inner, resolve } = mount(null);
    inner.addEventListener('contextmenu', (event) => event.preventDefault());
    contextMenuEvent(inner);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('marks the event after a menu key as coming from the keyboard', () => {
    const { inner, resolve, popup } = mount([{ id: 'a', label: 'A' }]);
    inner.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
    );
    contextMenuEvent(inner);
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'keyboard' }));
    // On Windows and Linux Chromium raises the event, so the key alone shows nothing.
    expect(popup).toHaveBeenCalledTimes(1);
    contextMenuEvent(inner);
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'mouse' }));
  });

  it('opens the menu for Shift+F10 on macOS', () => {
    const { input, popup, resolve } = mount('edit', true);
    input.focus();
    const key = new KeyboardEvent('keydown', {
      key: 'F10',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ target: input, source: 'keyboard' }),
    );
    expect(popup).toHaveBeenCalledWith(expect.objectContaining({ items: [], edit: true }));
  });

  it('lets Shift+F10 through on macOS when the pane shows no menu', () => {
    const { inner, popup } = mount(null, true);
    const key = new KeyboardEvent('keydown', {
      key: 'F10',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    inner.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
    expect(popup).not.toHaveBeenCalled();
  });
});
