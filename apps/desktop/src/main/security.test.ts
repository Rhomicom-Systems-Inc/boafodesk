import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  openExternal: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock('electron', () => ({
  app: { on: vi.fn(), whenReady: () => new Promise(() => undefined) },
  session: {},
  shell: { openExternal: electron.openExternal },
}));

import type { Session, WebContents, WebFrameMain } from 'electron';
import {
  CONTENT_SECURITY_POLICY,
  createFrameGuard,
  hardenSession,
  hardenWebContents,
  isAppUrl,
  openExternalSafe,
  parseExternalUrl,
  resolveRendererEntry,
  withCspHeader,
  type RendererEntry,
} from './security';

const indexHtmlPath = resolve('/opt/Kentedesk/resources/app.asar/out/renderer/index.html');
const fileEntry: RendererEntry = { kind: 'file', path: indexHtmlPath };
const fileUrl = pathToFileURL(indexHtmlPath).href;
const devEntry: RendererEntry = {
  kind: 'dev',
  url: 'http://localhost:5173/index.html',
  origin: 'http://localhost:5173',
};

describe('resolveRendererEntry', () => {
  it('uses the dev server origin when not packaged', () => {
    expect(
      resolveRendererEntry({
        devUrl: 'http://localhost:5173/index.html',
        isPackaged: false,
        indexHtmlPath,
      }),
    ).toEqual(devEntry);
  });

  it('ignores the dev URL in a packaged app', () => {
    expect(
      resolveRendererEntry({ devUrl: 'http://localhost:5173', isPackaged: true, indexHtmlPath }),
    ).toEqual(fileEntry);
  });

  it('uses the file when there is no dev URL', () => {
    expect(resolveRendererEntry({ devUrl: undefined, isPackaged: false, indexHtmlPath })).toEqual(
      fileEntry,
    );
  });

  it('refuses dev URLs that are not http or https', () => {
    for (const devUrl of ['file:///tmp/index.html', 'data:text/html,hi', 'not a url']) {
      expect(() => resolveRendererEntry({ devUrl, isPackaged: false, indexHtmlPath })).toThrow();
    }
  });
});

describe('isAppUrl', () => {
  it('accepts the exact renderer file, with any query or hash', () => {
    expect(isAppUrl(fileEntry, fileUrl)).toBe(true);
    expect(isAppUrl(fileEntry, `${fileUrl}#/tab/1`)).toBe(true);
    expect(isAppUrl(fileEntry, `${fileUrl}?x=1`)).toBe(true);
  });

  it('rejects every other file and scheme for a file entry', () => {
    const rejected = [
      'file:///etc/passwd',
      pathToFileURL(resolve(indexHtmlPath, '../other.html')).href,
      `${fileUrl}/extra`,
      `${fileUrl}.evil.html`,
      fileUrl.replace('file:///', 'file://example.com/'),
      'https://example.com/',
      'http://localhost:5173/',
      'about:blank',
      'data:text/html,hi',
      'javascript:alert(1)',
      '',
      'not a url',
    ];
    for (const url of rejected) expect(isAppUrl(fileEntry, url), url).toBe(false);
  });

  it('resolves dot segments and encoded characters before comparing', () => {
    expect(isAppUrl(fileEntry, fileUrl.replace('/renderer/', '/renderer/../renderer/'))).toBe(true);
    expect(isAppUrl(fileEntry, fileUrl.replace('index.html', '%69ndex.html'))).toBe(true);
    expect(isAppUrl(fileEntry, fileUrl.replace('/renderer/', '/renderer%2F'))).toBe(false);
  });

  it('compares origins for a dev entry, not prefixes', () => {
    expect(isAppUrl(devEntry, 'http://localhost:5173/')).toBe(true);
    expect(isAppUrl(devEntry, 'http://localhost:5173/src/main.tsx?t=1')).toBe(true);

    const rejected = [
      'http://localhost:51730/',
      'http://localhost:5173.example.com/',
      'http://localhost:5173@example.com/',
      'https://localhost:5173/',
      'http://127.0.0.1:5173/',
      fileUrl,
      'about:blank',
      'data:text/html,hi',
    ];
    for (const url of rejected) expect(isAppUrl(devEntry, url), url).toBe(false);
  });
});

describe('createFrameGuard', () => {
  const frame = (overrides: Partial<Record<keyof WebFrameMain, unknown>>): WebFrameMain =>
    ({ url: fileUrl, parent: null, isDestroyed: () => false, ...overrides }) as WebFrameMain;
  const guard = createFrameGuard(fileEntry);

  it('accepts the top frame that shows the renderer', () => {
    expect(guard(frame({}))).toBe(true);
  });

  it('rejects missing, destroyed, nested and foreign frames', () => {
    expect(guard(null)).toBe(false);
    expect(guard(frame({ isDestroyed: () => true }))).toBe(false);
    expect(guard(frame({ parent: frame({}) }))).toBe(false);
    expect(guard(frame({ url: 'https://example.com/' }))).toBe(false);
    expect(guard(frame({ url: 'file:///tmp/index.html' }))).toBe(false);
  });
});

describe('parseExternalUrl', () => {
  it('allows http, https and mailto', () => {
    expect(parseExternalUrl('https://example.com/a?b=c#d')).toBe('https://example.com/a?b=c#d');
    expect(parseExternalUrl('HTTP://Example.com')).toBe('http://example.com/');
    expect(parseExternalUrl('mailto:someone@example.com')).toBe('mailto:someone@example.com');
  });

  it('rejects everything else', () => {
    const rejected = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
      'smb://server/share',
      'ms-settings:privacy',
      'vscode://file/etc/passwd',
      'ftp://example.com/',
      'about:blank',
      '//example.com',
      '/etc/passwd',
      'C:\\Windows\\System32\\calc.exe',
      'https://',
      'https://user:secret@example.com/',
      'https://example.com@evil.example/',
      '',
    ];
    for (const url of rejected) expect(parseExternalUrl(url), url).toBeNull();
  });
});

describe('openExternalSafe', () => {
  beforeEach(() => {
    electron.openExternal.mockReset();
    electron.openExternal.mockResolvedValue(undefined);
  });

  it('opens an allowed URL in its normalized form', async () => {
    await expect(openExternalSafe('https://Example.com')).resolves.toBe(true);
    expect(electron.openExternal).toHaveBeenCalledWith('https://example.com/');
  });

  it('does not call the shell for a blocked URL', async () => {
    await expect(openExternalSafe('file:///Applications/Calculator.app')).resolves.toBe(false);
    expect(electron.openExternal).not.toHaveBeenCalled();
  });

  it('reports a failure from the operating system as false', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    electron.openExternal.mockRejectedValue(new Error('no handler'));
    await expect(openExternalSafe('mailto:someone@example.com')).resolves.toBe(false);
    expect(errorLog).toHaveBeenCalledTimes(1);
    errorLog.mockRestore();
  });
});

describe('content security policy', () => {
  it('allows nothing remote except https images', () => {
    const directives = CONTENT_SECURITY_POLICY.split(';').map((d) => d.trim());
    expect(directives).toContain("img-src 'self' data: blob: kd-file: https:");
    const others = directives.filter((d) => !d.startsWith('img-src '));
    expect(others.join('; ')).not.toMatch(/https?:|wss?:|\*|unsafe-eval/);
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/http:|wss?:|\*|unsafe-eval/);
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self';");
  });

  it('matches the meta tag in the renderer index.html', () => {
    const html = readFileSync(resolve(__dirname, '../renderer/index.html'), 'utf8');
    const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
    expect(meta?.[1]).toBe(CONTENT_SECURITY_POLICY);
  });

  it('replaces an existing header whatever its case', () => {
    expect(
      withCspHeader({ 'content-security-policy': ['default-src *'], 'X-Other': ['1'] }),
    ).toEqual({ 'X-Other': ['1'], 'Content-Security-Policy': [CONTENT_SECURITY_POLICY] });
    expect(withCspHeader(undefined)).toEqual({
      'Content-Security-Policy': [CONTENT_SECURITY_POLICY],
    });
  });
});

describe('hardenSession', () => {
  function fakeSession() {
    return {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      setDevicePermissionHandler: vi.fn(),
      webRequest: { onHeadersReceived: vi.fn() },
    };
  }

  it('denies permission requests, checks and device access', () => {
    const ses = fakeSession();
    hardenSession(ses as unknown as Session, fileEntry);

    const callback = vi.fn();
    ses.setPermissionRequestHandler.mock.calls[0]?.[0](null, 'media', callback);
    expect(callback).toHaveBeenCalledWith(false);
    expect(ses.setPermissionCheckHandler.mock.calls[0]?.[0](null, 'clipboard-read')).toBe(false);
    expect(ses.setDevicePermissionHandler.mock.calls[0]?.[0]({})).toBe(false);
  });

  it('sets no header handler for the packaged app', () => {
    const ses = fakeSession();
    hardenSession(ses as unknown as Session, fileEntry);
    expect(ses.webRequest.onHeadersReceived).not.toHaveBeenCalled();
  });

  it('sets the CSP header on dev server responses only', () => {
    const ses = fakeSession();
    hardenSession(ses as unknown as Session, devEntry);

    const [filter, listener] = ses.webRequest.onHeadersReceived.mock.calls[0] ?? [];
    expect(filter).toEqual({ urls: ['http://localhost:5173/*'] });
    const callback = vi.fn();
    listener({ responseHeaders: { 'Content-Type': ['text/html'] } }, callback);
    expect(callback).toHaveBeenCalledWith({
      responseHeaders: {
        'Content-Type': ['text/html'],
        'Content-Security-Policy': [CONTENT_SECURITY_POLICY],
      },
    });
  });
});

describe('hardenWebContents', () => {
  type Handler = (event: Record<string, unknown>) => void;

  function fakeContents() {
    const handlers = new Map<string, Handler>();
    const contents = {
      setWindowOpenHandler: vi.fn(),
      on: (name: string, handler: Handler) => handlers.set(name, handler),
    };
    hardenWebContents(contents as unknown as WebContents, fileEntry);
    const emit = (name: string, event: Record<string, unknown>): boolean => {
      const preventDefault = vi.fn();
      const handler = handlers.get(name);
      if (!handler) throw new Error(`No handler for ${name}`);
      handler({ ...event, preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    return { contents, emit };
  }

  beforeEach(() => {
    electron.openExternal.mockReset();
    electron.openExternal.mockResolvedValue(undefined);
  });

  it('denies every new window and hands web links to the system browser', () => {
    const { contents } = fakeContents();
    const open = contents.setWindowOpenHandler.mock.calls[0]?.[0] as (details: {
      url: string;
    }) => unknown;

    expect(open({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    expect(electron.openExternal).toHaveBeenCalledWith('https://example.com/');

    electron.openExternal.mockClear();
    for (const url of ['about:blank', 'file:///etc/passwd', fileUrl, 'javascript:alert(1)']) {
      expect(open({ url })).toEqual({ action: 'deny' });
    }
    expect(electron.openExternal).not.toHaveBeenCalled();
  });

  it('blocks navigation and redirects away from the renderer', () => {
    const { emit } = fakeContents();
    for (const name of ['will-navigate', 'will-redirect']) {
      expect(emit(name, { url: 'https://example.com/' })).toBe(true);
      expect(emit(name, { url: 'file:///etc/passwd' })).toBe(true);
      expect(emit(name, { url: fileUrl })).toBe(false);
    }
  });

  it('blocks every navigation in a subframe', () => {
    const { emit } = fakeContents();
    expect(emit('will-frame-navigate', { url: fileUrl, isMainFrame: true })).toBe(false);
    expect(emit('will-frame-navigate', { url: fileUrl, isMainFrame: false })).toBe(true);
    expect(emit('will-frame-navigate', { url: 'https://example.com/', isMainFrame: true })).toBe(
      true,
    );
  });

  it('blocks webview tags', () => {
    const { emit } = fakeContents();
    expect(emit('will-attach-webview', {})).toBe(true);
  });
});
