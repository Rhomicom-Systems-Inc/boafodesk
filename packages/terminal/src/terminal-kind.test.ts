// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { unavailableWorkbenchServices } from '@boafodesk/contracts';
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
