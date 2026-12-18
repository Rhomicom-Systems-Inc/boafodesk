// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import type { SettingsAccess } from '@boafodesk/contracts';
import { createTerminalView, setTerminalViewSettings, terminalContextMenu } from './view';

const webgl = vi.hoisted(() => ({ attempts: 0 }));

// Counts attempts to turn WebGL on. It throws as it would with no graphics.
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    constructor() {
      webgl.attempts += 1;
      throw new Error('No WebGL');
    }
  },
}));

function pasteEvent(text: string): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
  return event;
}

describe('createTerminalView paste confirm', () => {
  let host: HTMLElement;

  beforeAll(() => {
    // No graphics here, so the view must fall back to the DOM renderer.
    HTMLCanvasElement.prototype.getContext = () => null;
    // jsdom has no matchMedia, which xterm.js reads for the pixel ratio.
    window.matchMedia = (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
      }) as unknown as MediaQueryList;
  });

  afterEach(() => {
    host.remove();
    setTerminalViewSettings(null);
  });

  function mount() {
    host = document.createElement('div');
    document.body.append(host);
    const input: string[] = [];
    const view = createTerminalView(host, {
      onInput: (data) => input.push(data),
      onResize: () => undefined,
    });
    return { view, input };
  }

  it('asks before pasting more than one line and cancels with Escape', () => {
    const { view } = mount();
    const event = pasteEvent('one\ntwo');
    host.querySelector('textarea')?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const dialog = host.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Paste 2 lines?');
    expect(document.activeElement?.textContent).toBe('Cancel');
    const [, paste] = [...host.querySelectorAll('button')];
    const preview = host.querySelector<HTMLElement>('pre.kd-terminal-paste-preview');
    paste?.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(preview);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(paste);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    view.dispose();
  });

  it('leaves a single line to the terminal', () => {
    const { view } = mount();
    const event = pasteEvent('ls -la');
    host.querySelector('textarea')?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    view.dispose();
  });

  it('sends the text only after Paste is chosen', async () => {
    const { view, input } = mount();
    host.querySelector('textarea')?.dispatchEvent(pasteEvent('one\ntwo'));
    expect(input).toEqual([]);
    const buttons = host.querySelectorAll('button');
    (buttons[1] as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    expect(input.join('')).toContain('one');
    expect(input.join('')).toContain('two');
    view.dispose();
  });

  it('removes the confirm when the view is disposed', () => {
    const { view } = mount();
    host.querySelector('textarea')?.dispatchEvent(pasteEvent('a\nb'));
    view.dispose();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });

  function menuAt(target: Element | null, shiftKey = false) {
    return terminalContextMenu({ target, x: 0, y: 0, source: 'mouse', shiftKey });
  }

  it('offers copy, paste, select all and clear in the terminal', () => {
    const { view } = mount();
    const textarea = host.querySelector('textarea');
    const menu = menuAt(textarea);
    expect(Array.isArray(menu)).toBe(true);
    const items = menu as readonly { id?: string; role?: string; enabled?: boolean }[];
    expect(items.map((item) => item.id ?? 'separator')).toEqual([
      'terminal.copy',
      'terminal.paste',
      'separator',
      'terminal.selectAll',
      'terminal.clear',
    ]);
    expect(items[0]).toMatchObject({ role: 'copy', enabled: false });
    expect(items[1]).toMatchObject({ role: 'paste' });
    expect(menuAt(document.body)).toBeUndefined();
    view.dispose();
    expect(menuAt(textarea)).toBeUndefined();
  });

  it('leaves a plain right-click to a program that reads the mouse', async () => {
    const { view } = mount();
    const textarea = host.querySelector('textarea');
    view.write('\x1b[?1000h');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(menuAt(textarea)).toBeNull();
    expect(Array.isArray(menuAt(textarea, true))).toBe(true);
    view.dispose();
  });

  it('redraws every row when the terminal comes back into view', () => {
    const shown: IntersectionObserverCallback[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          shown.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const refresh = vi.spyOn(Terminal.prototype, 'refresh');
    try {
      const { view } = mount();
      Object.defineProperty(host, 'clientWidth', { value: 400 });
      Object.defineProperty(host, 'clientHeight', { value: 200 });
      // xterm.js watches the host too. The view's own observer is the last.
      const onShown = shown.at(-1);
      refresh.mockClear();

      window.dispatchEvent(new Event('focus'));
      expect(refresh).toHaveBeenLastCalledWith(0, view.rows - 1);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(refresh).toHaveBeenCalledTimes(2);
      onShown?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as never);
      expect(refresh).toHaveBeenCalledTimes(2);
      onShown?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
      expect(refresh).toHaveBeenCalledTimes(3);

      view.dispose();
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(refresh).toHaveBeenCalledTimes(3);
    } finally {
      refresh.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('defers redraw across animation frames while hidden, deduplicates calls, and cancels on dispose', () => {
    let visibility = 'hidden';
    const baseGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = baseGetComputedStyle(el, pseudo);
      if (el === host) {
        return { ...style, visibility } as CSSStyleDeclaration;
      }
      return style;
    });
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
    const refresh = vi.spyOn(Terminal.prototype, 'refresh');
    try {
      const { view } = mount();
      Object.defineProperty(host, 'clientWidth', { value: 400 });
      Object.defineProperty(host, 'clientHeight', { value: 200 });
      frames.clear();
      refresh.mockClear();

      // While hidden, concurrent redraw() calls schedule at most one frame.
      view.redraw();
      view.redraw();
      expect(refresh).not.toHaveBeenCalled();
      expect(frames.size).toBe(1);

      // Frame 1 still hidden -> schedules frame 2.
      const firstCb = [...frames.values()][0]!;
      frames.clear();
      firstCb(16);
      expect(refresh).not.toHaveBeenCalled();
      expect(frames.size).toBe(1);

      // Frame 2 Dockview clears visibility: hidden -> refreshes immediately.
      visibility = 'visible';
      const secondCb = [...frames.values()][0]!;
      frames.clear();
      secondCb(32);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenLastCalledWith(0, view.rows - 1);

      // Calling focus() also triggers redraw().
      view.focus();
      expect(refresh).toHaveBeenCalledTimes(2);

      // Pending frames cancel cleanly on dispose().
      visibility = 'hidden';
      view.redraw();
      expect(frames.size).toBe(1);
      view.dispose();
      expect(cancelSpy).toHaveBeenCalled();
      expect(frames.size).toBe(0);
    } finally {
      refresh.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('skips WebGL when terminal.gpuRendering is off', () => {
    webgl.attempts = 0;
    mount().view.dispose();
    expect(webgl.attempts).toBe(1);
    const settings: SettingsAccess = {
      get: <T>(key: string) => (key === 'terminal.gpuRendering' ? false : undefined) as T,
      set: () => Promise.resolve(),
      onChange: () => () => undefined,
    };
    setTerminalViewSettings(settings);
    mount().view.dispose();
    expect(webgl.attempts).toBe(1);
  });
});
