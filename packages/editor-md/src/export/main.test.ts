import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InvokeHandler, MainRegistry } from '@boafodesk/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showSaveDialog = vi.fn();

interface FakeSession {
  webRequest: { onBeforeRequest: ReturnType<typeof vi.fn> };
  setPermissionRequestHandler: () => void;
  clearStorageData: ReturnType<typeof vi.fn>;
  clearCache: ReturnType<typeof vi.fn>;
}
/** One session per partition, as Electron gives. */
const sessions = vi.hoisted(() => new Map<unknown, unknown>());
const windows = vi.hoisted(() => ({
  created: [] as { partition: unknown; session: unknown; destroyed: boolean }[],
}));

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  BrowserWindow: class {
    static fromId = () => undefined;
    destroyed = false;
    entry: { partition: unknown; session: unknown; destroyed: boolean };
    webContents: {
      session: FakeSession;
      setWindowOpenHandler: () => void;
      printToPDF: () => Promise<Buffer>;
    };
    constructor(options: { webPreferences: { partition: unknown } }) {
      const partition = options.webPreferences.partition;
      if (!sessions.has(partition)) {
        const fresh: FakeSession = {
          webRequest: { onBeforeRequest: vi.fn() },
          setPermissionRequestHandler: () => undefined,
          clearStorageData: vi.fn(async () => undefined),
          clearCache: vi.fn(async () => undefined),
        };
        sessions.set(partition, fresh);
      }
      const session = sessions.get(partition) as FakeSession;
      this.webContents = {
        session,
        setWindowOpenHandler: () => undefined,
        printToPDF: async () => Buffer.from('PDF'),
      };
      this.entry = { partition, session, destroyed: false };
      windows.created.push(this.entry);
    }
    loadFile = async () => undefined;
    destroy = () => {
      this.entry.destroyed = true;
    };
  },
  dialog: { showSaveDialog: (...args: unknown[]) => showSaveDialog(...args) },
}));

const { defaultFileName, registerExportMain } = await import('./main');

type Handlers = Record<string, InvokeHandler<never>>;

function setup(isAllowed: (path: string) => boolean) {
  const handlers: Handlers = {};
  const registry = {
    handle: (channel: string, handler: InvokeHandler<never>) => {
      handlers[channel] = handler;
    },
    service: () => ({ isAllowed }),
  } as unknown as MainRegistry;
  registerExportMain(registry);
  return (channel: string, request: unknown) =>
    (handlers[channel] as unknown as (r: unknown, s: { windowId: number }) => Promise<unknown>)(
      request,
      { windowId: 1 },
    );
}

describe('defaultFileName', () => {
  it('adds the extension and removes characters files cannot hold', () => {
    expect(defaultFileName('a/b:c', 'pdf')).toBe('a-b-c.pdf');
    expect(defaultFileName('  ', 'html')).toBe('Untitled.html');
  });
});

describe('export:run', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kd-export-test-'));
    showSaveDialog.mockReset();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes html with local images inlined and offers the document folder', async () => {
    await writeFile(join(dir, 'pic.png'), 'PNG');
    const target = join(dir, 'out.html');
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
    const call = setup((path) => path.startsWith(dir));

    const result = await call('export:run', {
      format: 'html',
      html: '<img src="pic.png"><img src="/etc/passwd.png">',
      documentPath: join(dir, 'doc.md'),
      title: 'doc',
    });

    expect(result).toEqual({ path: target });
    const options = showSaveDialog.mock.calls[0]?.[0] as { defaultPath: string };
    expect(options.defaultPath).toBe(join(dir, 'doc.html'));
    const written = await readFile(target, 'utf8');
    expect(written).toContain(`data:image/png;base64,${Buffer.from('PNG').toString('base64')}`);
    expect(written).toContain('src="/etc/passwd.png"');
  });

  it('returns a null path when the dialog is cancelled', async () => {
    showSaveDialog.mockResolvedValue({ canceled: true });
    const call = setup(() => true);
    expect(
      await call('export:run', { format: 'html', html: 'x', documentPath: null, title: 't' }),
    ).toEqual({ path: null });
  });

  it('refuses a request without its source text', async () => {
    const call = setup(() => true);
    await expect(
      call('export:run', { format: 'docx', html: 'x', documentPath: null, title: 't' }),
    ).rejects.toThrow('needs markdown');
    expect(showSaveDialog).not.toHaveBeenCalled();
  });

  it('shares one in-memory session across PDF exports and clears it after each', async () => {
    windows.created.length = 0;
    const call = setup(() => true);
    for (const name of ['a.pdf', 'b.pdf']) {
      showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(dir, name) });
      await call('export:run', { format: 'pdf', html: '<p>x</p>', documentPath: null, title: 't' });
    }
    expect(windows.created).toHaveLength(2);
    const [first, second] = windows.created;
    expect(first?.partition).toBe('kd-export');
    expect(second?.session).toBe(first?.session);
    const session = first?.session as FakeSession;
    expect(session.webRequest.onBeforeRequest).toHaveBeenCalledTimes(1);
    expect(session.clearStorageData).toHaveBeenCalledTimes(2);
    expect(session.clearCache).toHaveBeenCalledTimes(2);
    expect(windows.created.every((entry) => entry.destroyed)).toBe(true);

    const guard = session.webRequest.onBeforeRequest.mock.calls[0]?.[0] as (
      details: { url: string },
      callback: (response: { cancel: boolean }) => void,
    ) => void;
    const cancelled = (url: string) => {
      let result: boolean | undefined;
      guard({ url }, (response) => (result = response.cancel));
      return result;
    };
    expect(cancelled('data:image/png;base64,AA==')).toBe(false);
    expect(cancelled('https://example.com/x.png')).toBe(true);
    expect(cancelled('file:///etc/passwd')).toBe(true);
  });
});
