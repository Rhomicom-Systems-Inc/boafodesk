import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeHandler,
  InvokeRequest,
  InvokeResponse,
  MainRegistry,
  PathAccess,
} from '@boafodesk/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkerLike } from './match-runner';
import { createInProcessWorker } from './test-worker';
import { MAX_MATCHES, registerSearchHandlers, type SearchHandlers } from './handlers';

interface SentEvent {
  windowId: number;
  channel: string;
  payload: Record<string, unknown>;
}

class FakeRegistry {
  readonly handlers = new Map<string, InvokeHandler<InvokeChannel>>();
  readonly sent: SentEvent[] = [];
  constructor(readonly paths: PathAccess) {}

  asRegistry(): MainRegistry {
    return {
      handle: (channel: InvokeChannel, handler: InvokeHandler<InvokeChannel>) => {
        this.handlers.set(channel, handler);
      },
      send: <C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>) => {
        this.sent.push({ windowId, channel, payload: payload as Record<string, unknown> });
      },
      service: () => this.paths,
      registerSetting: () => undefined,
      registerMigrations: () => undefined,
      onShutdown: () => undefined,
      provide: () => undefined,
    } as unknown as MainRegistry;
  }

  invoke<C extends InvokeChannel>(
    channel: C,
    request: InvokeRequest<C>,
    windowId = 1,
  ): Promise<InvokeResponse<C>> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return Promise.resolve(handler(request as never, { windowId })) as Promise<InvokeResponse<C>>;
  }

  async waitForDone(searchId: string): Promise<SentEvent> {
    for (let i = 0; i < 500; i++) {
      const done = this.sent.find(
        (e) => e.channel === 'search:done' && e.payload.searchId === searchId,
      );
      if (done) return done;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('search:done never arrived');
  }
}

let project: string;
let outside: string;
let fake: FakeRegistry;
let handlers: SearchHandlers;

const baseQuery = {
  isRegex: false,
  caseSensitive: false,
  wholeWord: false,
  include: [] as string[],
  exclude: [] as string[],
  roots: [] as string[],
};

beforeEach(async () => {
  project = await realpath(await mkdtemp(join(tmpdir(), 'kd-search-project-')));
  outside = await realpath(await mkdtemp(join(tmpdir(), 'kd-search-outside-')));
  const paths: PathAccess = {
    isAllowed: (path) =>
      path === project || path.startsWith(project + '/') || path.startsWith(outside + '/'),
    grant: () => undefined,
    projectFolders: () => [project],
  };
  baseQuery.roots = [project];
  fake = new FakeRegistry(paths);
  handlers = registerSearchHandlers(fake.asRegistry(), { createWorker: createInProcessWorker });
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

async function put(root: string, relative: string, content: string | Buffer): Promise<string> {
  const target = join(root, relative);
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, content);
  return target;
}

describe('search:listFiles', () => {
  it('lists sorted relative paths and honors .gitignore', async () => {
    await put(project, '.gitignore', 'ignored/\n');
    await put(project, 'b.txt', '');
    await put(project, 'a/z.txt', '');
    await put(project, 'ignored/x.txt', '');
    const result = await fake.invoke('search:listFiles', { root: project });
    expect(result).toEqual({ files: ['.gitignore', 'a/z.txt', 'b.txt'], truncated: false });
  });

  it('refuses a folder outside the project folders', async () => {
    await expect(fake.invoke('search:listFiles', { root: outside })).rejects.toThrow();
    await expect(fake.invoke('search:listFiles', { root: '/' })).rejects.toThrow();
    await expect(fake.invoke('search:listFiles', { root: 'relative/path' })).rejects.toThrow();
  });

  it('accepts a folder inside a project folder', async () => {
    await put(project, 'sub/a.txt', '');
    const result = await fake.invoke('search:listFiles', { root: join(project, 'sub') });
    expect(result.files).toEqual(['a.txt']);
  });

  it('refuses a symlink inside the project that points outside', async () => {
    try {
      await symlink(outside, join(project, 'escape'));
    } catch {
      return;
    }
    await expect(
      fake.invoke('search:listFiles', { root: join(project, 'escape') }),
    ).rejects.toThrow();
  });
});

describe('search:start', () => {
  async function run(query: Partial<typeof baseQuery> & { pattern: string; roots?: string[] }) {
    const { searchId } = await fake.invoke('search:start', {
      ...baseQuery,
      roots: [project],
      ...query,
    });
    const done = await fake.waitForDone(searchId);
    const results = fake.sent.filter(
      (e) => e.channel === 'search:result' && e.payload.searchId === searchId,
    );
    return { done, results };
  }

  it('sends one result per file with matches, then done', async () => {
    await put(project, 'a.txt', 'one\nhello world\n');
    await put(project, 'b.txt', 'nothing');
    await put(project, 'sub/c.txt', 'Hello hello');
    const { done, results } = await run({ pattern: 'hello' });
    expect(results.map((r) => r.payload.path)).toEqual([
      join(project, 'a.txt'),
      join(project, 'sub/c.txt'),
    ]);
    expect(results.every((r) => r.windowId === 1)).toBe(true);
    expect(done.payload).toMatchObject({ filesSearched: 3, truncated: false });
    expect(done.payload.error).toBeUndefined();
    const first = results[0]?.payload.matches as { line: number; column: number; length: number }[];
    expect(first[0]).toMatchObject({ line: 2, column: 1, length: 5 });
  });

  it('applies include and exclude globs', async () => {
    await put(project, 'a.ts', 'needle');
    await put(project, 'b.md', 'needle');
    await put(project, 'docs/c.ts', 'needle');
    const { results } = await run({ pattern: 'needle', include: ['*.ts'], exclude: ['docs'] });
    expect(results.map((r) => r.payload.path)).toEqual([join(project, 'a.ts')]);
  });

  it('skips binary files, files over 5 MB and files that are not UTF-8', async () => {
    await put(project, 'bin.dat', Buffer.from('needle\0needle'));
    await put(project, 'big.txt', 'needle ' + 'x'.repeat(5 * 1024 * 1024));
    await put(project, 'latin.txt', Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0xe9]));
    await put(project, 'ok.txt', 'needle');
    const { results } = await run({ pattern: 'needle' });
    expect(results.map((r) => r.payload.path)).toEqual([join(project, 'ok.txt')]);
  });

  it('ends with done and an error for an invalid regex', async () => {
    const { done, results } = await run({ pattern: '(', isRegex: true });
    expect(results).toEqual([]);
    expect(typeof done.payload.error).toBe('string');
  });

  it('does not loop on zero-length regex matches', async () => {
    await put(project, 'a.txt', 'baab\n\nxx');
    const { done, results } = await run({ pattern: 'a*', isRegex: true });
    expect(results).toHaveLength(1);
    expect(done.payload.truncated).toBe(false);
  });

  it('stops at the match limit and reports truncation', async () => {
    await put(project, 'a.txt', 'x\n'.repeat(MAX_MATCHES + 50));
    const { done, results } = await run({ pattern: 'x' });
    const count = results.reduce((sum, r) => sum + (r.payload.matches as unknown[]).length, 0);
    expect(count).toBe(MAX_MATCHES);
    expect(done.payload.truncated).toBe(true);
  });

  it('refuses roots outside the project folders', async () => {
    await expect(
      fake.invoke('search:start', { ...baseQuery, pattern: 'x', roots: [outside] }),
    ).rejects.toThrow();
    await expect(
      fake.invoke('search:start', { ...baseQuery, pattern: 'x', roots: [project, outside] }),
    ).rejects.toThrow();
  });

  it('cancel ends the search with done', async () => {
    for (let i = 0; i < 200; i++) await put(project, `f${i}.txt`, 'needle');
    const { searchId } = await fake.invoke('search:start', {
      ...baseQuery,
      pattern: 'needle',
      roots: [project],
    });
    await fake.invoke('search:cancel', { searchId });
    const done = await fake.waitForDone(searchId);
    expect(done.payload.filesSearched).toBeLessThan(200);
  });

  it('ignores a cancel from another window', async () => {
    for (let i = 0; i < 20; i++) await put(project, `f${i}.txt`, 'needle');
    const { searchId } = await fake.invoke('search:start', {
      ...baseQuery,
      pattern: 'needle',
      roots: [project],
    });
    await fake.invoke('search:cancel', { searchId }, 2);
    const done = await fake.waitForDone(searchId);
    expect(done.payload.filesSearched).toBe(20);
  });

  it('sends nothing more after its window closes', async () => {
    for (let i = 0; i < 50; i++) await put(project, `f${i}.txt`, 'needle');
    const { searchId } = await fake.invoke('search:start', {
      ...baseQuery,
      pattern: 'needle',
      roots: [project],
    });
    await new Promise((resolve) => setImmediate(resolve));
    handlers.cancelWindow(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      fake.sent.some((e) => e.channel === 'search:done' && e.payload.searchId === searchId),
    ).toBe(false);
  });
});

describe('search:replace', () => {
  const query = { ...baseQuery, pattern: 'foo' };

  /** Files as the renderer sends them: the path and the mtime the search saw. */
  async function filesOf(...paths: string[]): Promise<{ path: string; mtimeMs: number }[]> {
    const files = [];
    for (const path of paths) {
      let mtimeMs = 0;
      try {
        mtimeMs = (await stat(path)).mtimeMs;
      } catch {
        // A missing file keeps mtime 0 and fails in the handler.
      }
      files.push({ path, mtimeMs });
    }
    return files;
  }

  async function replace(paths: string[], replacement: string, q: typeof query = query) {
    return await fake.invoke('search:replace', {
      query: q,
      replacement,
      files: await filesOf(...paths),
    });
  }

  it('replaces matches and keeps CRLF and BOM', async () => {
    const path = await put(project, 'a.txt', '\uFEFFfoo\r\nbar foo\r\n');
    const result = await replace([path], 'baz');
    expect(result).toEqual({ filesChanged: 1, replacements: 2, failed: [], skipped: [] });
    expect(await readFile(path, 'utf8')).toBe('\uFEFFbaz\r\nbar baz\r\n');
  });

  it('reports each written file with its new modified time', async () => {
    const written: [string, number][] = [];
    const own = new FakeRegistry(fake.paths);
    registerSearchHandlers(own.asRegistry(), {
      createWorker: createInProcessWorker,
      onWritten: (path, mtimeMs) => void written.push([path, mtimeMs]),
    });
    const path = await put(project, 'w.txt', 'foo');
    const untouched = await put(project, 'n.txt', 'nothing');
    await own.invoke('search:replace', {
      query,
      replacement: 'bar',
      files: await filesOf(path, untouched),
    });
    expect(written).toEqual([[path, (await stat(path)).mtimeMs]]);
  });

  it('uses regex replacement semantics only for regex queries', async () => {
    const regexPath = await put(project, 'r.txt', 'a-b');
    await replace([regexPath], '$2-$1', { ...baseQuery, pattern: '(\\w)-(\\w)', isRegex: true });
    expect(await readFile(regexPath, 'utf8')).toBe('b-a');
    const literalPath = await put(project, 'l.txt', 'foo');
    await replace([literalPath], '$&');
    expect(await readFile(literalPath, 'utf8')).toBe('$&');
  });

  it('keeps the file mode and leaves no temp files', async () => {
    const path = await put(project, 'run.sh', 'foo');
    await chmod(path, 0o755);
    await replace([path], 'bar');
    expect((await stat(path)).mode & 0o777).toBe(0o755);
    expect(await readdir(project)).toEqual(['run.sh']);
  });

  it('skips files that are not UTF-8 and reports them', async () => {
    const latin = await put(project, 'latin.txt', Buffer.from([0x66, 0x6f, 0x6f, 0xe9]));
    const none = await put(project, 'none.txt', 'nothing');
    const result = await replace([latin, none], 'x');
    expect(result).toEqual({
      filesChanged: 0,
      replacements: 0,
      failed: [],
      skipped: [{ path: latin, reason: 'notText' }],
    });
    expect(await readFile(latin)).toEqual(Buffer.from([0x66, 0x6f, 0x6f, 0xe9]));
  });

  it('skips a file that changed since the search', async () => {
    const path = await put(project, 'a.txt', 'foo');
    const files = await filesOf(path);
    const later = new Date(Date.now() + 5000);
    await utimes(path, later, later);
    const result = await fake.invoke('search:replace', { query, replacement: 'x', files });
    expect(result.skipped).toEqual([{ path, reason: 'changed' }]);
    expect(result.filesChanged).toBe(0);
    expect(await readFile(path, 'utf8')).toBe('foo');
  });

  it('reports paths outside the project as failed and leaves them alone', async () => {
    const stray = await put(outside, 'secret.txt', 'foo');
    const result = await replace([stray], 'x');
    expect(result.failed.map((f) => f.path)).toEqual([stray]);
    expect(await readFile(stray, 'utf8')).toBe('foo');
  });

  it('changes the good files and reports the failed ones', async () => {
    const good = await put(project, 'good.txt', 'foo');
    const stray = await put(outside, 'secret.txt', 'foo');
    const result = await replace([stray, good], 'x');
    expect(result.filesChanged).toBe(1);
    expect(result.replacements).toBe(1);
    expect(result.failed.map((f) => f.path)).toEqual([stray]);
    expect(await readFile(stray, 'utf8')).toBe('foo');
  });

  it('refuses a symlinked file', async () => {
    const target = await put(project, 'real.txt', 'foo');
    const link = join(project, 'link.txt');
    try {
      await symlink(target, link);
    } catch {
      return;
    }
    const result = await replace([link], 'x');
    expect(result.failed.map((f) => f.path)).toEqual([link]);
    expect(await readFile(target, 'utf8')).toBe('foo');
  });

  it('accepts a child whose name starts with two dots', async () => {
    const path = await put(project, '..notes/a.txt', 'foo');
    const result = await replace([path], 'x');
    expect(result.filesChanged).toBe(1);
  });

  it('rejects an invalid regex', async () => {
    const path = await put(project, 'a.txt', 'foo');
    await expect(
      replace([path], 'x', { ...baseQuery, pattern: '(', isRegex: true }),
    ).rejects.toThrow();
  });
});

describe('slow patterns', () => {
  const slow = { ...baseQuery, pattern: '(a+)+$', isRegex: true };

  it('skips a file whose match runs past the budget and reports it', async () => {
    const hung = createWorkerThatNeverAnswers();
    const registry = new FakeRegistry({
      isAllowed: () => true,
      grant: () => undefined,
      projectFolders: () => [project],
    });
    registerSearchHandlers(registry.asRegistry(), { createWorker: () => hung, budgetMs: 30 });
    await put(project, 'a.txt', 'aaaa');
    const { searchId } = await registry.invoke('search:start', { ...slow, roots: [project] });
    const done = await registry.waitForDone(searchId);
    expect(done.payload.skippedCount).toBe(1);
    expect(done.payload.skipped).toEqual([{ path: join(project, 'a.txt'), reason: 'timeout' }]);
  });

  it('reports a replace that times out as skipped', async () => {
    const hung = createWorkerThatNeverAnswers();
    const registry = new FakeRegistry({
      isAllowed: () => true,
      grant: () => undefined,
      projectFolders: () => [project],
    });
    registerSearchHandlers(registry.asRegistry(), { createWorker: () => hung, budgetMs: 30 });
    const path = await put(project, 'a.txt', 'aaaa');
    const result = await registry.invoke('search:replace', {
      query: { ...slow, roots: [project] },
      replacement: 'x',
      files: [{ path, mtimeMs: (await stat(path)).mtimeMs }],
    });
    expect(result.skipped).toEqual([{ path, reason: 'timeout' }]);
    expect(await readFile(path, 'utf8')).toBe('aaaa');
  });
});

function createWorkerThatNeverAnswers(): WorkerLike {
  return {
    postMessage: () => undefined,
    on: () => undefined,
    terminate: () => Promise.resolve(0),
  };
}
