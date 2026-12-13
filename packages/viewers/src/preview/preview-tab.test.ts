// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unavailableWorkbenchServices, type TabContext } from '@boafodesk/contracts';
import { mountHtmlPreview } from './preview-tab';
import { remoteContentSetting } from './settings';
import { restoreHtmlPreviewState } from './state';

type Handler = (request: unknown) => unknown;

const PATH = '/site/index.html';
const URL_ONE = `kd-preview://${'a'.repeat(64)}/index.html`;
const URL_TWO = `kd-preview://${'b'.repeat(64)}/index.html`;

let calls: { channel: string; request: unknown }[];
let listeners: Map<string, Set<(payload: unknown) => void>>;
let handlers: Record<string, Handler>;
let host: HTMLElement;
let remembered: string[];
let showStatus: ReturnType<typeof vi.fn>;
let setSetting: ReturnType<typeof vi.fn>;

function install(): void {
  const api = {
    invoke: (channel: string, request?: unknown) => {
      calls.push({ channel, request });
      const handler = handlers[channel];
      if (!handler) return Promise.reject(new Error(`No handler for ${channel}`));
      try {
        return Promise.resolve(handler(request));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    on: (channel: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => set.delete(listener);
    },
  };
  (window as unknown as { boafodesk: unknown }).boafodesk = api;
}

function emit(channel: string, payload: unknown): void {
  listeners.get(channel)?.forEach((listener) => listener(payload));
}

const called = (channel: string) => calls.filter((call) => call.channel === channel);

function context(tabId = 'tab-1'): TabContext {
  return {
    tabId,
    setTitle: vi.fn(),
    setDirty: vi.fn(),
    symbolsChanged: vi.fn(),
    stateChanged: vi.fn(),
    services: unavailableWorkbenchServices({
      showStatus: showStatus as never,
      settings: {
        get: ((key: string) => {
          if (key !== remoteContentSetting.key) throw new Error('unknown setting');
          return remembered;
        }) as never,
        set: setSetting as never,
        onChange: () => () => undefined,
      },
    }),
    t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  };
}

const frame = (): HTMLIFrameElement => {
  const found = host.querySelector('iframe');
  if (!found) throw new Error('No frame');
  return found;
};

beforeEach(() => {
  calls = [];
  listeners = new Map();
  remembered = [];
  showStatus = vi.fn();
  setSetting = vi.fn(() => Promise.resolve());
  handlers = {
    'viewer:preview:open': () => ({ ok: true, url: URL_ONE, scope: 'folder' }),
    'viewer:preview:close': () => undefined,
    'file:watch': () => undefined,
    'file:unwatch': () => undefined,
  };
  install();
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  host.remove();
  vi.restoreAllMocks();
});

describe('HTML preview tab', () => {
  it('shows the issued URL in a frame with an empty sandbox and no referrer', async () => {
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    expect(called('viewer:preview:open')[0]?.request).toEqual({
      tabId: 'tab-1',
      path: PATH,
      allowRemote: false,
    });
    expect(frame().getAttribute('sandbox')).toBe('');
    expect(frame().getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame().getAttribute('src')).toBe(URL_ONE);
    expect(host.textContent).toContain('viewers:preview.staticNote');
    expect(host.textContent).toContain('viewers:preview.remoteBlockedNote');
    expect(host.textContent).not.toContain('viewers:preview.fileScopeNote');
    expect(tab.isDirty).toBeUndefined();
  });

  it('says what a file opened alone is missing', async () => {
    handlers['viewer:preview:open'] = () => ({ ok: true, url: URL_ONE, scope: 'file' });
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    expect(host.textContent).toContain('viewers:preview.fileScopeNote');
  });

  it('shows a message for a missing, too large or non-HTML file', async () => {
    for (const reason of ['missing', 'too-large', 'not-html'] as const) {
      handlers['viewer:preview:open'] = () => ({ ok: false, reason });
      const el = document.createElement('div');
      host.append(el);
      const tab = mountHtmlPreview(el, { path: PATH, allowRemote: false }, context());
      await tab.ready;
      const text = el.querySelector('.kd-preview-message')?.textContent;
      expect(text).toBe(
        {
          missing: 'viewers:preview.missing',
          'too-large': 'viewers:preview.tooLarge',
          'not-html': 'viewers:preview.notHtml',
        }[reason],
      );
      expect(el.querySelector('iframe')?.hidden).toBe(true);
      tab.dispose();
    }
  });

  it('shows a failed open in the tab', async () => {
    handlers['viewer:preview:open'] = () => {
      throw new Error('denied');
    };
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    expect(host.querySelector('.kd-preview-message')?.textContent).toContain('denied');
  });

  it('opens again when the file changes, so a new scope applies, and after a delete', async () => {
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    const setSrc = vi.spyOn(frame(), 'src', 'set');
    emit('file:changed', { path: '/other.html', change: 'changed', mtimeMs: 1 });
    expect(setSrc).not.toHaveBeenCalled();
    emit('file:changed', { path: PATH, change: 'changed', mtimeMs: 2 });
    await vi.waitFor(() => expect(setSrc).toHaveBeenCalledWith(URL_ONE));
    expect(called('viewer:preview:open')).toHaveLength(2);

    emit('file:changed', { path: PATH, change: 'deleted', mtimeMs: null });
    expect(host.querySelector('.kd-preview-message')?.textContent).toBe('viewers:preview.missing');
    handlers['viewer:preview:open'] = () => ({ ok: true, url: URL_TWO, scope: 'folder' });
    emit('file:changed', { path: PATH, change: 'changed', mtimeMs: 3 });
    await vi.waitFor(() => expect(frame().getAttribute('src')).toBe(URL_TWO));
  });

  it('watches the file and stops when disposed', async () => {
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    await vi.waitFor(() => expect(called('file:watch')).toHaveLength(1));
    tab.dispose();
    await vi.waitFor(() => expect(called('file:unwatch')).toHaveLength(1));
    expect(called('file:unwatch')[0]?.request).toEqual({ path: PATH });
  });

  it('allows remote content for the file, opens again and remembers the file', async () => {
    const ctx = context();
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, ctx);
    await tab.ready;
    handlers['viewer:preview:open'] = () => ({ ok: true, url: URL_TWO, scope: 'folder' });
    const allow = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'viewers:preview.allowRemote',
    );
    allow?.click();
    await vi.waitFor(() => expect(frame().getAttribute('src')).toBe(URL_TWO));
    expect(called('viewer:preview:open')[1]?.request).toEqual({
      tabId: 'tab-1',
      path: PATH,
      allowRemote: true,
    });
    expect(setSetting).toHaveBeenCalledWith(remoteContentSetting.key, [PATH]);
    expect(tab.serialize()).toEqual({ path: PATH, allowRemote: true });
    expect(ctx.stateChanged).toHaveBeenCalled();
    expect(host.textContent).toContain('viewers:preview.remoteAllowedNote');
    expect([...host.querySelectorAll('button')]).toHaveLength(0);
  });

  it('starts with remote content allowed for a remembered file or saved state', async () => {
    remembered = [PATH];
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    expect(called('viewer:preview:open')[0]?.request).toMatchObject({ allowRemote: true });
    const other = document.createElement('div');
    host.append(other);
    remembered = [];
    const saved = mountHtmlPreview(other, { path: PATH, allowRemote: true }, context('tab-2'));
    await saved.ready;
    expect(called('viewer:preview:open')[1]?.request).toMatchObject({ allowRemote: true });
  });

  it('offers a blocked link for this tab only and opens it only on the click', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await tab.ready;
    emit('viewer:preview:blocked', { tabId: 'tab-2', url: 'https://other.example/' });
    expect(host.querySelector<HTMLElement>('.kd-preview-bar-alert')?.hidden).toBe(true);
    emit('viewer:preview:blocked', { tabId: 'tab-1', url: 'https://example.com/next' });
    const bar = host.querySelector<HTMLElement>('.kd-preview-bar-alert');
    expect(bar?.hidden).toBe(false);
    expect(bar?.textContent).toContain('https://example.com/next');
    const frame = host.querySelector('iframe');
    if (frame) frame.src = 'about:blank';
    emit('viewer:preview:blocked', { tabId: 'tab-1', url: 'https://example.com/next' });
    expect(frame?.src).toMatch(/^kd-preview:/);
    expect(open).not.toHaveBeenCalled();
    bar?.querySelector('button')?.click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('https://example.com/next');
    expect(bar?.hidden).toBe(true);
  });

  it('ends the token once when closed, and when moved to another window', async () => {
    const closing = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    await closing.ready;
    await closing.close?.();
    closing.dispose();
    expect(called('viewer:preview:close')).toHaveLength(1);
    expect(called('viewer:preview:close')[0]?.request).toEqual({ tabId: 'tab-1' });

    const other = document.createElement('div');
    host.append(other);
    const moving = mountHtmlPreview(other, { path: PATH, allowRemote: false }, context('tab-2'));
    await moving.ready;
    moving.dispose();
    expect(called('viewer:preview:close')).toHaveLength(2);
    expect(called('viewer:preview:close')[1]?.request).toEqual({ tabId: 'tab-2' });
  });

  it('shows nothing when the token arrives after the tab was disposed', async () => {
    const tab = mountHtmlPreview(host, { path: PATH, allowRemote: false }, context());
    const created = host.querySelector('iframe');
    tab.dispose();
    await tab.ready;
    expect(created?.getAttribute('src')).toBeNull();
    expect(called('viewer:preview:close')).toHaveLength(1);
  });
});

describe('HTML preview state', () => {
  it('restores older state without the allow flag', () => {
    expect(restoreHtmlPreviewState({ path: PATH })).toEqual({ path: PATH, allowRemote: false });
    expect(() => restoreHtmlPreviewState({})).toThrow();
  });
});
