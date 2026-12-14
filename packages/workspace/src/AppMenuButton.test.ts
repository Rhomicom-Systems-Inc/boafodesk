// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppMenuButton, isAppMenuKey } from './AppMenuButton';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

let root: Root | null = null;

function mount(onOpen: (x: number, y: number) => void): HTMLButtonElement {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(createElement(AppMenuButton, { label: 'Application menu', onOpen })));
  const button = host.querySelector('button');
  if (!button) throw new Error('No button');
  button.getBoundingClientRect = () => new DOMRect(4, 0, 46, 32);
  return button;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

function f10(init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'F10',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('AppMenuButton', () => {
  it('is a labeled menu button that opens the menu below itself', () => {
    const onOpen = vi.fn();
    const button = mount(onOpen);
    expect(button.getAttribute('aria-label')).toBe('Application menu');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-keyshortcuts')).toBe('F10');
    act(() => button.click());
    expect(onOpen).toHaveBeenCalledWith(4, 32);
  });

  it('opens the menu for F10 and claims the key', () => {
    const onOpen = vi.fn();
    mount(onOpen);
    const event = f10();
    expect(onOpen).toHaveBeenCalledWith(4, 32);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves F10 with a modifier, or already handled, alone', () => {
    const onOpen = vi.fn();
    mount(onOpen);
    expect(f10({ shiftKey: true }).defaultPrevented).toBe(false);
    f10({ ctrlKey: true });
    const handled = new KeyboardEvent('keydown', { key: 'F10', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('stops listening once removed', () => {
    const onOpen = vi.fn();
    mount(onOpen);
    act(() => root?.unmount());
    root = null;
    f10();
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('isAppMenuKey', () => {
  it('passes F10 typed into a terminal through to the terminal', () => {
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    const input = document.createElement('textarea');
    terminal.append(input);
    document.body.append(terminal);
    const event = new KeyboardEvent('keydown', { key: 'F10', bubbles: true });
    let result: boolean | null = null;
    input.addEventListener('keydown', (e) => (result = isAppMenuKey(e)));
    input.dispatchEvent(event);
    expect(result).toBe(false);
  });

  it('ignores other keys', () => {
    expect(isAppMenuKey(new KeyboardEvent('keydown', { key: 'F9' }))).toBe(false);
  });
});
