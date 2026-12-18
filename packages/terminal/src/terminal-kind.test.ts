// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { unavailableWorkbenchServices } from '@boafodesk/contracts';
import { Terminal } from '@xterm/xterm';
import { terminalKind } from './terminal-kind';
import { setTerminalViewSettings } from './view';

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    constructor() {
      throw new Error('No WebGL');
    }
  },
}));

describe('terminalKind state', () => {
  it('gives every new tab a restoreId', () => {
    const a = terminalKind.create();
    const b = terminalKind.create({ shellId: 'zsh', cwd: '/tmp' });
    expect(a.restoreId).toBeTruthy();
    expect(b.restoreId).toBeTruthy();
    expect(a.restoreId).not.toBe(b.restoreId);
    expect(b).toMatchObject({ shellId: 'zsh', cwd: '/tmp' });
  });

  it('adds a restoreId to state saved by an older version and keeps an existing one', () => {
    const old = terminalKind.restore({ sessionId: 's1', cwd: '/home' });
    expect(old.restoreId).toBeTruthy();
    expect(old).toMatchObject({ sessionId: 's1', cwd: '/home' });
    expect(terminalKind.restore({ restoreId: 'keep-me' }).restoreId).toBe('keep-me');
  });

  it('rejects state of the wrong shape', () => {
    expect(() => terminalKind.restore({ cwd: 5 })).toThrow();
  });
});

describe('terminalKind render', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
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
    document.body.replaceChildren();
    setTerminalViewSettings(null);
    delete (window as unknown as { boafodesk?: unknown }).boafodesk;
    vi.unstubAllGlobals();
  });

  it('adds kd-terminal-host to the tab host and removes it on dispose', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    (window as unknown as { boafodesk: unknown }).boafodesk = {
      invoke: () => Promise.resolve({ sessionId: 's1', scrollback: '' }),
      on: () => () => undefined,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const instance = terminalKind.render(host, terminalKind.create(), {
      tabId: 't1',
      setTitle: () => undefined,
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices({
        settings: {
          get: () => undefined as never,
          set: () => Promise.resolve(),
          onChange: () => () => undefined,
        },
      }),
      t: (key) => key,
    });
    expect(host.classList.contains('kd-terminal-host')).toBe(true);
    instance.dispose();
    expect(host.classList.contains('kd-terminal-host')).toBe(false);
  });
});

describe('terminalKind duplicate', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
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
    document.body.replaceChildren();
    setTerminalViewSettings(null);
    delete (window as unknown as { boafodesk?: unknown }).boafodesk;
    vi.unstubAllGlobals();
  });

  function mount(state: ReturnType<typeof terminalKind.create>, handlers: Record<string, Handler>) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    const calls: { channel: string; request: unknown }[] = [];
    const activeListeners = new Set<(tab: { tabId: string } | null) => void>();
    (window as unknown as { boafodesk: unknown }).boafodesk = {
      invoke: (channel: string, request: unknown) => {
        calls.push({ channel, request });
        const handler = handlers[channel];
        return handler ? Promise.resolve().then(() => handler(request)) : Promise.resolve();
      },
      on: () => () => undefined,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const instance = terminalKind.render(host, state, {
      tabId: 't1',
      setTitle: () => undefined,
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices({
        onActiveTabChange: (listener) => {
          activeListeners.add(listener as (tab: { tabId: string } | null) => void);
          return () => activeListeners.delete(listener as (tab: { tabId: string } | null) => void);
        },
        settings: {
          get: () => undefined as never,
          set: () => Promise.resolve(),
          onChange: () => () => undefined,
        },
      }),
      t: (key) => key,
    });
    return {
      instance,
      calls,
      host,
      emitActiveTab: (tabId: string) => {
        for (const listener of activeListeners) listener({ tabId });
      },
    };
  }

  type Handler = (request: unknown) => unknown;
  const live: Record<string, Handler> = {
    'pty:spawn': () => ({ sessionId: 's1', restored: null }),
    'pty:attach': () => ({ scrollback: '' }),
  };

  it('copies the shell and asks main for the live folder, never the session or restore ids', async () => {
    const state = terminalKind.create({ shellId: 'wsl:Ubuntu', cwd: '/start' });
    const { instance, calls } = mount(state, { ...live, 'pty:cwd': () => ({ cwd: '/now/here' }) });
    await vi.waitFor(() => expect(calls.some((c) => c.channel === 'pty:resize')).toBe(true));
    const init = await instance.duplicate?.();
    expect(calls.find((c) => c.channel === 'pty:cwd')?.request).toEqual({ sessionId: 's1' });
    expect(init).toEqual({ cwd: '/now/here', shellId: 'wsl:Ubuntu' });
    const copy = terminalKind.create(init as Partial<typeof state>);
    expect(copy.restoreId).not.toBe(state.restoreId);
    expect(copy.sessionId).toBeUndefined();
    instance.dispose();
  });

  it('falls back to the folder the tab knows when main has none or fails', async () => {
    const none = mount(terminalKind.create({ cwd: '/start' }), {
      ...live,
      'pty:cwd': () => ({ cwd: null }),
    });
    await vi.waitFor(() => expect(none.calls.some((c) => c.channel === 'pty:resize')).toBe(true));
    await expect(none.instance.duplicate?.()).resolves.toEqual({ cwd: '/start' });
    none.instance.dispose();

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = mount(terminalKind.create({ cwd: '/start' }), {
      ...live,
      'pty:cwd': () => {
        throw new Error('gone');
      },
    });
    await vi.waitFor(() =>
      expect(failing.calls.some((c) => c.channel === 'pty:resize')).toBe(true),
    );
    await expect(failing.instance.duplicate?.()).resolves.toEqual({ cwd: '/start' });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    failing.instance.dispose();
  });

  it('opens the default shell in the default folder when nothing is known', async () => {
    const { instance, calls } = mount(terminalKind.create(), {
      ...live,
      'pty:attach': () => null,
    });
    await vi.waitFor(() => expect(calls.filter((c) => c.channel === 'pty:attach')).toHaveLength(1));
    await expect(instance.duplicate?.()).resolves.toEqual({});
    expect(calls.some((c) => c.channel === 'pty:cwd')).toBe(false);
    instance.dispose();
  });

  it('redraws when its tab becomes active and stops after dispose', async () => {
    const refresh = vi.spyOn(Terminal.prototype, 'refresh');
    try {
      const { instance, host, emitActiveTab } = mount(terminalKind.create(), live);
      Object.defineProperty(host, 'clientWidth', { value: 400 });
      Object.defineProperty(host, 'clientHeight', { value: 200 });
      refresh.mockClear();

      emitActiveTab('other-tab');
      expect(refresh).not.toHaveBeenCalled();

      emitActiveTab('t1');
      expect(refresh).toHaveBeenCalledTimes(1);

      instance.dispose();
      emitActiveTab('t1');
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      refresh.mockRestore();
    }
  });
});
