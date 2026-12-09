// @vitest-environment jsdom
import type { ActiveTab, BoafodeskApi, WorkbenchServices } from '@boafodesk/contracts';
import { unavailableWorkbenchServices } from '@boafodesk/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FindInFilesView, SEARCH_DEBOUNCE_MS } from './find-view';

type Listener = (payload: never) => void;

function setup(folders: string[] = ['/work/app'], tabs: ActiveTab[] = []) {
  const calls: { channel: string; request: unknown }[] = [];
  const listeners = new Map<string, Listener>();
  const opened: { path: string; location: unknown }[] = [];
  let dialogAnswer = 0;
  const api = {
    invoke: (channel: string, request: unknown) => {
      calls.push({ channel, request });
      if (channel === 'search:start') return Promise.resolve({ searchId: `s${calls.length}` });
      if (channel === 'dialog:message') return Promise.resolve({ response: dialogAnswer });
      if (channel === 'search:replace') {
        return Promise.resolve({
          filesChanged: 1,
          replacements: 2,
          failed: [{ path: '/work/app/bad.ts', message: 'denied' }],
          skipped: [{ path: '/work/app/old.ts', reason: 'changed' }],
        });
      }
      return Promise.resolve(undefined);
    },
    on: (channel: string, listener: Listener) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
  } as unknown as BoafodeskApi;
  const services: WorkbenchServices = unavailableWorkbenchServices({
    translate: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
    listTabs: () => tabs,
    openFile: (path, options) => {
      opened.push({ path, location: options?.location });
      return Promise.resolve();
    },
    projects: {
      list: () => folders,
      add: () => Promise.resolve(null),
      remove: () => Promise.resolve(),
      onChange: () => () => undefined,
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const view = new FindInFilesView(host, services, api);
  return {
    host,
    view,
    calls,
    opened,
    setDialogAnswer: (value: number) => {
      dialogAnswer = value;
    },
    emit: (channel: string, payload: unknown) => listeners.get(channel)?.(payload as never),
    type: (selector: string, value: string) => {
      const input = host.querySelector<HTMLInputElement>(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    },
  };
}

const QUERY = '[aria-label="search:queryLabel"]';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function searchTwoFiles(t: ReturnType<typeof setup>) {
  t.type(QUERY, 'foo');
  await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
  for (const name of ['a', 'b']) {
    t.emit('search:result', {
      searchId: 's1',
      path: `/work/app/${name}.ts`,
      mtimeMs: 5,
      matches: [{ line: 1, column: 1, length: 3, preview: 'foo', previewOffset: 0 }],
    });
  }
  t.emit('search:done', {
    searchId: 's1',
    filesSearched: 2,
    truncated: false,
    skipped: [],
    skippedCount: 0,
  });
  await flush();
}

const replaceButton = (t: ReturnType<typeof setup>) =>
  Array.from(t.host.querySelectorAll('button')).find(
    (b) => b.textContent === 'search:replaceAll',
  ) as HTMLButtonElement;

describe('FindInFilesView replace safety', () => {
  it('leaves out files with unsaved changes and says so', async () => {
    const dirtyTab = {
      tabId: 't',
      kindId: 'text',
      title: 'a',
      instance: { getPath: () => '/work/app/a.ts', isDirty: () => true },
    } as unknown as ActiveTab;
    const t = setup(['/work/app'], [dirtyTab]);
    await searchTwoFiles(t);
    replaceButton(t).click();
    await flush();
    const replace = t.calls.find((c) => c.channel === 'search:replace');
    expect(replace?.request).toMatchObject({ files: [{ path: '/work/app/b.ts', mtimeMs: 5 }] });
    expect(t.host.querySelector('.kd-search-problems')?.textContent).toContain('skip_unsaved');
  });

  it('shows failed and skipped files returned by main', async () => {
    const t = setup();
    await searchTwoFiles(t);
    replaceButton(t).click();
    await flush();
    await flush();
    const text = t.host.querySelector('.kd-search-problems')?.textContent ?? '';
    expect(text).toContain('denied');
    expect(text).toContain('skip_changed');
  });

  it('cuts a long replacement in the confirm dialog', async () => {
    const t = setup();
    await searchTwoFiles(t);
    t.type('[aria-label="search:replaceLabel"]', 'x'.repeat(5000));
    replaceButton(t).click();
    await flush();
    const dialog = t.calls.find((c) => c.channel === 'dialog:message');
    expect((dialog?.request as { message: string }).message.length).toBeLessThan(1000);
  });
});

describe('FindInFilesView', () => {
  it('starts a search after the debounce and cancels the previous one', async () => {
    const t = setup();
    t.type(QUERY, 'a');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 10);
    t.type(QUERY, 'ab');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 10);
    expect(t.calls.filter((c) => c.channel === 'search:start')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(20);
    const starts = t.calls.filter((c) => c.channel === 'search:start');
    expect(starts).toHaveLength(1);
    expect(starts[0]?.request).toMatchObject({
      pattern: 'ab',
      roots: ['/work/app'],
      isRegex: false,
    });
    t.type(QUERY, 'abc');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(t.calls.some((c) => c.channel === 'search:cancel')).toBe(true);
  });

  it('shows grouped results and opens a match at its location', async () => {
    const t = setup();
    t.type(QUERY, 'needle');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    const searchId = 's1';
    t.emit('search:result', {
      searchId,
      path: '/work/app/src/a.ts',
      mtimeMs: 1,
      matches: [{ line: 3, column: 5, length: 6, preview: '  a needle here', previewOffset: 4 }],
    });
    t.emit('search:done', {
      searchId,
      filesSearched: 4,
      truncated: false,
      skipped: [],
      skippedCount: 0,
    });
    await flush();
    const rows = t.host.querySelectorAll('[role="treeitem"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(t.host.querySelector('mark')?.textContent).toBe('needle');
    expect(t.host.querySelector('[role="status"]')?.textContent).toContain('summary');
    (rows[1] as HTMLElement).click();
    expect(t.opened).toEqual([{ path: '/work/app/src/a.ts', location: { line: 3, column: 5 } }]);
  });

  it('keeps events that arrive before search:start answers', async () => {
    const t = setup();
    t.type(QUERY, 'x');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    t.emit('search:done', {
      searchId: 's1',
      filesSearched: 0,
      truncated: false,
      skipped: [],
      skippedCount: 0,
    });
    await flush();
    expect(t.host.querySelector('[role="status"]')?.textContent).toBe('search:noResults');
  });

  it('shows an error from main', async () => {
    const t = setup();
    t.type(QUERY, '(');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    t.emit('search:done', {
      searchId: 's1',
      filesSearched: 0,
      truncated: false,
      skipped: [],
      skippedCount: 0,
      error: 'bad regex',
    });
    await flush();
    const status = t.host.querySelector<HTMLElement>('[role="status"]');
    expect(status?.textContent).toContain('bad regex');
    expect(status?.dataset.error).toBe('true');
  });

  it('moves between rows with the arrow keys and collapses a file', async () => {
    const t = setup();
    t.type(QUERY, 'n');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    t.emit('search:result', {
      searchId: 's1',
      path: '/work/app/a.ts',
      mtimeMs: 1,
      matches: [
        { line: 1, column: 1, length: 1, preview: 'n', previewOffset: 0 },
        { line: 2, column: 1, length: 1, preview: 'n', previewOffset: 0 },
      ],
    });
    await flush();
    const rows = Array.from(t.host.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    rows[0]?.focus();
    const press = (key: string) =>
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press('ArrowDown');
    expect(document.activeElement).toBe(rows[1]);
    press('ArrowLeft');
    expect(document.activeElement).toBe(rows[0]);
    press('ArrowLeft');
    expect(rows[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(rows[1]?.hidden).toBe(true);
    press('ArrowRight');
    expect(rows[1]?.hidden).toBe(false);
  });

  it('asks before replacing and sends the paths that had results', async () => {
    const t = setup();
    t.type(QUERY, 'foo');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    t.emit('search:result', {
      searchId: 's1',
      path: '/work/app/a.ts',
      mtimeMs: 77,
      matches: [{ line: 1, column: 1, length: 3, preview: 'foo', previewOffset: 0 }],
    });
    t.emit('search:done', {
      searchId: 's1',
      filesSearched: 1,
      truncated: false,
      skipped: [],
      skippedCount: 0,
    });
    await flush();
    t.type('[aria-label="search:replaceLabel"]', 'bar');
    const button = Array.from(t.host.querySelectorAll('button')).find(
      (b) => b.textContent === 'search:replaceAll',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    t.setDialogAnswer(1);
    button.click();
    await flush();
    expect(t.calls.some((c) => c.channel === 'search:replace')).toBe(false);

    t.setDialogAnswer(0);
    button.click();
    await flush();
    const replace = t.calls.find((c) => c.channel === 'search:replace');
    expect(replace?.request).toMatchObject({
      replacement: 'bar',
      files: [{ path: '/work/app/a.ts', mtimeMs: 77 }],
    });
    expect(t.calls.filter((c) => c.channel === 'search:start')).toHaveLength(2);
  });

  it('shows the add folder message once when no folder is open', async () => {
    const t = setup([]);
    const message = t.host.querySelector<HTMLElement>('.kd-search-nofolder');
    expect(message?.hidden).toBe(false);
    t.type(QUERY, 'x');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(t.calls.some((c) => c.channel === 'search:start')).toBe(false);
    expect(t.host.querySelector<HTMLElement>('[role="status"]')?.textContent).toBe('');
  });

  it('submits on Enter in Include, Exclude, and Replace inputs', async () => {
    const t = setup();
    t.type(QUERY, 'foo');
    t.type('[aria-label="search:includeLabel"]', 'src/**');
    t.host
      .querySelector('[aria-label="search:includeLabel"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(t.calls.filter((c) => c.channel === 'search:start')).toHaveLength(1);

    t.type('[aria-label="search:excludeLabel"]', 'dist');
    t.host
      .querySelector('[aria-label="search:excludeLabel"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(t.calls.filter((c) => c.channel === 'search:start')).toHaveLength(2);

    t.emit('search:result', {
      searchId: 's2',
      path: '/work/app/a.ts',
      mtimeMs: 1,
      matches: [{ line: 1, column: 1, length: 3, preview: 'foo', previewOffset: 0 }],
    });
    t.emit('search:done', {
      searchId: 's2',
      filesSearched: 1,
      truncated: false,
      skipped: [],
      skippedCount: 0,
    });
    await flush();

    t.type('[aria-label="search:replaceLabel"]', 'bar');
    t.host
      .querySelector('[aria-label="search:replaceLabel"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(t.calls.some((c) => c.channel === 'search:replace')).toBe(true);
  });

  it('sets aria-selected, aria-setsize, aria-posinset, and disclosure chevrons on tree rows', async () => {
    const t = setup();
    await searchTwoFiles(t);
    const rows = Array.from(t.host.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    expect(rows).toHaveLength(4);
    expect(rows[0]?.getAttribute('aria-selected')).toBe('true');
    expect(rows[0]?.getAttribute('aria-setsize')).toBe('2');
    expect(rows[0]?.getAttribute('aria-posinset')).toBe('1');
    expect(rows[1]?.getAttribute('aria-setsize')).toBe('1');
    expect(rows[1]?.getAttribute('aria-posinset')).toBe('1');
    expect(rows[1]?.getAttribute('aria-selected')).toBe('false');
    expect(rows[2]?.getAttribute('aria-setsize')).toBe('2');
    expect(rows[2]?.getAttribute('aria-posinset')).toBe('2');

    const chevronBefore = rows[0]?.querySelector('svg.kd-search-chevron');
    expect(chevronBefore?.getAttribute('aria-hidden')).toBe('true');
    rows[0]?.click();
    expect(rows[0]?.getAttribute('aria-expanded')).toBe('false');
    const chevronAfter = rows[0]?.querySelector('svg.kd-search-chevron');
    expect(chevronAfter).not.toBe(chevronBefore);

    rows[3]?.click();
    expect(rows[3]?.getAttribute('aria-selected')).toBe('true');
    expect(rows[0]?.getAttribute('aria-selected')).toBe('false');
  });

  it('sets aria-pressed on the toggles', () => {
    const t = setup();
    const toggle = t.host.querySelector<HTMLButtonElement>(
      '[aria-label="search:useRegex"]',
    ) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    toggle.click();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });
});
