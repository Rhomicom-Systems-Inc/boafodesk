import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isExistingFile,
  OsFileOpener,
  pathsFromArgv,
  secondInstanceDataSchema,
  type OsFileOpenerDeps,
} from './os-files';

describe('pathsFromArgv', () => {
  it('skips the executable and flags, and resolves relative paths', () => {
    const cwd = resolve('/work');
    expect(
      pathsFromArgv(['/app/boafodesk', '-psn_0_123', '--flag=1', 'notes.md', '/abs/a.txt'], {
        defaultApp: false,
        cwd,
      }),
    ).toEqual([join(cwd, 'notes.md'), resolve('/abs/a.txt')]);
  });

  it('also skips the app folder when run from source', () => {
    expect(pathsFromArgv(['electron', '.', 'a.md'], { defaultApp: true, cwd: '/w' })).toEqual([
      resolve('/w', 'a.md'),
    ]);
    expect(pathsFromArgv(['electron', '.'], { defaultApp: true, cwd: '/w' })).toEqual([]);
  });

  it('turns file URLs from Linux file managers into paths', () => {
    const local = resolve('/home/ama/My notes #1.md');
    const url = pathToFileURL(local).href;
    expect(url).toContain('%20');
    expect(pathsFromArgv(['/app/boafodesk', url], { defaultApp: false, cwd: '/w' })).toEqual([
      local,
    ]);
    expect(
      pathsFromArgv(['/app/boafodesk', url.replace('file:', 'FILE:')], {
        defaultApp: false,
        cwd: '/w',
      }),
    ).toEqual([local]);
  });

  // On Windows a file URL with a host is a UNC path, so it is kept there.
  it.skipIf(process.platform === 'win32')(
    'skips file URLs on another host, malformed ones and other URLs',
    () => {
      expect(
        pathsFromArgv(
          [
            '/app/boafodesk',
            'file://server/share/a.md',
            'file:///a%2Fb.md',
            'https://example.com/a.md',
            'sftp://host/a.md',
          ],
          { defaultApp: false, cwd: '/w' },
        ),
      ).toEqual([]);
    },
  );
});

describe('secondInstanceDataSchema', () => {
  it('accepts paths and refuses anything else', () => {
    expect(secondInstanceDataSchema.safeParse({ paths: ['/a.md'] }).success).toBe(true);
    expect(secondInstanceDataSchema.safeParse({ paths: [1] }).success).toBe(false);
    expect(secondInstanceDataSchema.safeParse(undefined).success).toBe(false);
  });
});

describe('isExistingFile', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is true for a file only', async () => {
    dir = mkdtempSync(join(tmpdir(), 'kd-os-files-'));
    writeFileSync(join(dir, 'a.md'), 'a');
    await expect(isExistingFile(join(dir, 'a.md'))).resolves.toBe(true);
    await expect(isExistingFile(dir)).resolves.toBe(false);
    await expect(isExistingFile(join(dir, 'missing.md'))).resolves.toBe(false);
  });
});

function setup(options: { files?: string[]; ready?: number; windows?: boolean } = {}) {
  const files = new Set(options.files ?? ['/a.md', '/b.txt']);
  const state = { ready: options.ready, windows: options.windows ?? options.ready !== undefined };
  const delivered: [number, readonly string[]][] = [];
  const deps: OsFileOpenerDeps = {
    isFile: async (path) => files.has(path),
    readyWindow: () => state.ready,
    hasWindow: () => state.windows,
    openWindow: vi.fn(() => {
      state.windows = true;
    }),
    deliver: (windowId, paths) => delivered.push([windowId, paths]),
    onError: vi.fn(),
  };
  return { opener: new OsFileOpener(deps), deps, delivered, state };
}

describe('OsFileOpener', () => {
  it('waits for the app to start, then sends files and drops folders', async () => {
    const { opener, delivered } = setup({ ready: 1 });
    opener.add(['/a.md', '/folder', '/b.txt']);
    await vi.waitFor(() => expect(delivered).toEqual([]));
    opener.start();
    await vi.waitFor(() => expect(delivered).toEqual([[1, ['/a.md', '/b.txt']]]));
  });

  it('waits for a ready window after the app started', async () => {
    const { opener, delivered, state } = setup({ windows: true });
    opener.start();
    opener.add(['/a.md']);
    await new Promise((done) => setTimeout(done, 0));
    expect(delivered).toEqual([]);
    state.ready = 3;
    opener.flush();
    expect(delivered).toEqual([[3, ['/a.md']]]);
  });

  it('opens a window when none is open (macOS)', async () => {
    const { opener, deps, delivered, state } = setup();
    opener.start();
    opener.add(['/a.md']);
    await vi.waitFor(() => expect(deps.openWindow).toHaveBeenCalledOnce());
    state.ready = 5;
    opener.flush();
    expect(delivered).toEqual([[5, ['/a.md']]]);
  });

  it('sends nothing when every path is a folder or missing', async () => {
    const { opener, deps, delivered } = setup();
    opener.start();
    opener.add(['/folder']);
    await new Promise((done) => setTimeout(done, 0));
    expect(delivered).toEqual([]);
    expect(deps.openWindow).not.toHaveBeenCalled();
  });

  it('splits long lists into events of at most 100 paths', async () => {
    const files = Array.from({ length: 150 }, (_, i) => `/f${i}.txt`);
    const { opener, delivered } = setup({ files, ready: 1 });
    opener.start();
    opener.add(files);
    await vi.waitFor(() => expect(delivered.map(([, paths]) => paths.length)).toEqual([100, 50]));
  });
});
