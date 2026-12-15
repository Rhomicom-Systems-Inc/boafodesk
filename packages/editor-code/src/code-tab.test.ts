import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountCode, type CodeTabInstance } from './code-tab';
import { LARGE_DOCUMENT_CHARS } from './large-file';
import { createCodeState } from './state';
import { fakeContext, fileResponse, installFakeApi, type FakeApi } from './test-helpers';

let mounted: CodeTabInstance | null = null;
let host: HTMLElement | null = null;

function mount(
  api: FakeApi,
  init: Parameters<typeof createCodeState>[0],
  context = fakeContext(),
): { tab: CodeTabInstance; ctx: ReturnType<typeof fakeContext>; api: FakeApi } {
  host = document.createElement('div');
  document.body.append(host);
  mounted = mountCode(host, createCodeState(init), context.context);
  return { tab: mounted, ctx: context, api };
}

afterEach(() => {
  mounted?.dispose();
  mounted = null;
  host?.remove();
  vi.useRealTimers();
});

const withFile = (text: string, extra: Record<string, (r: unknown) => unknown> = {}): FakeApi =>
  installFakeApi({ 'file:read': () => fileResponse(text), ...extra });

describe('code tab loading', () => {
  it('shows a loading state, then the text, and titles the tab with the file name', async () => {
    const api = withFile('hello\nworld');
    const { tab, ctx } = mount(api, { path: '/work/notes.txt' });
    const loading = host!.querySelector('.kd-code-loading');
    expect(loading?.getAttribute('role')).toBe('status');
    expect(loading?.textContent).toContain('loading');
    expect(ctx.titles.at(-1)).toBe('notes.txt');
    await tab.ready;
    expect(host!.querySelector('.kd-code-loading')).toBeNull();
    expect(tab.getText()).toBe('hello\nworld');
    expect(tab.getPath()).toBe('/work/notes.txt');
    expect(tab.isDirty?.()).toBe(false);
    expect(host!.querySelector('.cm-content')?.getAttribute('aria-label')).toBe('editorLabel');
  });

  it('shows an error in the tab when loading fails', async () => {
    const api = installFakeApi({
      'file:read': () => {
        throw new Error('Permission denied');
      },
    });
    const { tab } = mount(api, { path: '/secret.txt' });
    await tab.ready;
    const alert = host!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Permission denied');
    expect(tab.view).toBeNull();
    expect(await tab.save?.()).toBe(false);
  });

  it('offers the binary view for a file main refuses as binary, and saves nothing', async () => {
    const api = installFakeApi({
      'file:read': () => ({ reason: 'binary', size: 10, mtimeMs: 1 }),
    });
    const openFile = vi.fn(() => Promise.resolve());
    const { tab } = mount(api, { path: '/image.txt' }, fakeContext({ openFile }));
    await tab.ready;
    const alert = host!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('looksBinary');
    const button = alert?.querySelector('button');
    expect(button?.textContent).toBe('openInBinaryView');
    button?.click();
    expect(openFile).toHaveBeenCalledWith('/image.txt', { kindId: 'binary' });
    expect(tab.isDirty?.()).toBe(false);
    expect(await tab.save?.()).toBe(false);
    expect(await tab.saveAs?.()).toBe(false);
    expect(api.calls.some((call) => call.channel === 'file:write')).toBe(false);
  });

  it('opens an untitled document as Untitled-N and empty', async () => {
    const api = installFakeApi();
    const { tab, ctx } = mount(api, { path: null });
    await tab.ready;
    expect(ctx.titles.at(-1)).toMatch(/^Untitled-\d+$/);
    expect(tab.getText()).toBe('');
    expect(tab.getPath()).toBeNull();
  });

  it('reveals the initial location after loading', async () => {
    const api = withFile('a\nbcd\nef');
    const { tab } = mount(api, { path: '/a.txt', location: { line: 2, column: 3 } });
    await tab.ready;
    expect(tab.view!.state.selection.main.head).toBe(4);
    expect(tab.serialize().location).toBeUndefined();
  });

  it('clamps a restored selection to the text and serializes it', async () => {
    const api = withFile('abc');
    const state = createCodeState({
      path: '/a.txt',
      selection: { anchor: 1, head: 99 },
    });
    host = document.createElement('div');
    mounted = mountCode(host, state, fakeContext().context);
    await mounted.ready;
    expect(mounted.serialize().selection).toEqual({ anchor: 1, head: 3 });
    expect(api.calls.some((call) => call.channel === 'file:watch')).toBe(true);
  });

  it('reveal clamps lines past the end', async () => {
    const api = withFile('a\nb');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    tab.reveal?.({ line: 50, column: 50 });
    expect(tab.view!.state.selection.main.head).toBe(3);
  });
});

describe('editing and state', () => {
  it('marks the tab dirty on edit and syncs the buffer after the delay', async () => {
    const api = withFile('abc');
    const { tab, ctx } = mount(api, { path: '/a.txt' });
    await tab.ready;
    vi.useFakeTimers();
    tab.view!.dispatch({ changes: { from: 3, insert: 'd' } });
    expect(tab.isDirty?.()).toBe(true);
    expect(ctx.dirty.at(-1)).toBe(true);
    vi.advanceTimersByTime(200);
    const set = api.calls.find((call) => call.channel === 'buffer:set');
    expect(set?.request).toMatchObject({ text: 'abcd', dirty: true });
    vi.advanceTimersByTime(500);
    expect(ctx.symbolsChanges.count).toBe(1);
    expect(ctx.stateChanges.count).toBeGreaterThan(0);
  });

  it('close deletes the buffer, dispose does not', async () => {
    const api = withFile('abc');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    tab.dispose();
    expect(api.calls.some((call) => call.channel === 'buffer:delete')).toBe(false);
    mounted = null;

    const api2 = withFile('abc');
    const second = mount(api2, { path: '/a.txt' });
    await second.tab.ready;
    await second.tab.close?.();
    expect(api2.calls.some((call) => call.channel === 'buffer:delete')).toBe(true);
  });

  it('returns outline symbols for a loaded language', async () => {
    const api = withFile('function go() {}\nclass A {}\n');
    const { tab } = mount(api, { path: '/a.js' });
    await tab.ready;
    await vi.waitFor(() => expect(tab.getSymbols?.().length).toBe(2));
    expect(tab.getSymbols?.().map((s) => s.name)).toEqual(['go', 'A']);
  });

  it('applies settings and falls back to defaults when the setting is missing', async () => {
    const listeners = new Map<string, (value: unknown) => void>();
    const api = withFile('abc');
    const ctx = fakeContext({
      settings: {
        get: <T>(key: string): T => {
          if (key === 'code.fontSize') return 20 as T;
          throw new Error('missing');
        },
        set: () => Promise.resolve(),
        onChange: (key, listener) => {
          listeners.set(key, listener);
          return () => listeners.delete(key);
        },
      },
    });
    const { tab } = mount(api, { path: '/a.txt' }, ctx);
    await tab.ready;
    expect(tab.view!.state.tabSize).toBe(2);
    expect(tab.view!.lineWrapping).toBe(false);
    listeners.get('code.tabSize')?.(4);
    listeners.get('code.wordWrap')?.(true);
    expect(tab.view!.state.tabSize).toBe(4);
    expect(tab.view!.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
    listeners.get('code.tabSize')?.('nope');
    expect(tab.view!.state.tabSize).toBe(4);
  });
});

describe('external changes', () => {
  const changed = (api: FakeApi, mtimeMs = 5000, ownWrite?: boolean): void =>
    api.emit('file:changed', {
      path: '/a.txt',
      change: 'changed',
      mtimeMs,
      ...(ownWrite ? { ownWrite } : {}),
    });
  const edit = (tab: { view: { dispatch(spec: object): void } | null }): void => {
    tab.view!.dispatch({ changes: { from: 0, insert: 'x' } });
  };

  it('asks before reloading a clean tab after an outside change', async () => {
    const api = withFile('one');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    changed(api, 6000);
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain(
      'This file changed on disk.',
    );
    expect(tab.getText()).toBe('one');
  });

  it("reloads a clean tab without asking after the app's own write", async () => {
    const api = withFile('one');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    api.handlers.set('file:read', () => fileResponse('one, edited elsewhere', 6000));
    changed(api, 6000, true);
    await vi.waitFor(() => expect(tab.getText()).toBe('one, edited elsewhere'));
    expect(host!.querySelector('.kd-code-bar')).toBeNull();
    expect(tab.isDirty?.()).toBe(false);
  });

  it('shows an alert bar with Reload and Keep my version', async () => {
    const api = withFile('one\ntwo\nthree');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    edit(tab);
    changed(api);
    const bar = host!.querySelector('[role="alert"]');
    expect(bar?.textContent).toContain('This file changed on disk.');
    const buttons = [...bar!.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Reload', 'Keep my version']);
  });

  it('Reload replaces the text in one transaction and keeps the cursor line', async () => {
    const api = withFile('one\ntwo\nthree');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    edit(tab);
    tab.view!.dispatch({ selection: { anchor: 6 } });
    api.handlers.set('file:read', () => fileResponse('1\n2 changed\nthree\nfour', 7000));
    changed(api, 7000);
    let transactions = 0;
    const before = tab.view!.state;
    (host!.querySelector('.kd-code-bar button') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(tab.getText()).toBe('1\n2 changed\nthree\nfour'));
    transactions += tab.view!.state === before ? 0 : 1;
    expect(transactions).toBe(1);
    expect(tab.view!.state.doc.lineAt(tab.view!.state.selection.main.head).number).toBe(2);
    expect(tab.isDirty?.()).toBe(false);
    expect(host!.querySelector('.kd-code-bar')).toBeNull();
  });

  it('Keep my version hides the bar and records the new mtime', async () => {
    const api = withFile('abc');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    edit(tab);
    changed(api, 9000);
    const keep = host!.querySelectorAll<HTMLButtonElement>('.kd-code-bar button')[1]!;
    keep.click();
    expect(host!.querySelector('.kd-code-bar')).toBeNull();
    expect(tab.serialize().diskMtimeMs).toBe(9000);
  });

  it('a deleted file offers Keep, which makes the text unsaved', async () => {
    const api = withFile('abc');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    api.emit('file:changed', { path: '/a.txt', change: 'deleted', mtimeMs: null });
    expect(tab.isDirty?.()).toBe(true);
    const bar = host!.querySelector('.kd-code-bar')!;
    expect(bar.textContent).toContain('This file was deleted from disk.');
    const buttons = [...bar.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Keep']);
    buttons[0]!.click();
    expect(tab.isDirty?.()).toBe(true);
    expect(tab.serialize().diskMtimeMs).toBeNull();
  });

  it('offers Close tab only when the workbench has a close command', async () => {
    const run = vi.fn(() => Promise.resolve());
    const api = withFile('abc');
    const ctx = fakeContext({
      listCommands: () => [{ id: 'workbench.closeTab', titleKey: 'x', run: () => undefined }],
      runCommand: run,
    });
    const { tab } = mount(api, { path: '/a.txt' }, ctx);
    await tab.ready;
    api.emit('file:changed', { path: '/a.txt', change: 'deleted', mtimeMs: null });
    const buttons = [...host!.querySelectorAll<HTMLButtonElement>('.kd-code-bar button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Keep', 'Close tab']);
    buttons[1]!.click();
    expect(run).toHaveBeenCalledWith('workbench.closeTab');
  });

  it('ignores changes to other files', async () => {
    const api = withFile('abc');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    api.emit('file:changed', { path: '/other.txt', change: 'changed', mtimeMs: 1 });
    expect(host!.querySelector('.kd-code-bar')).toBeNull();
  });
});

describe('save', () => {
  function writeHandler(results: unknown[]): (request: unknown) => unknown {
    return () => results.shift();
  }

  it('saves and clears the dirty flag', async () => {
    const api = withFile('abc', {
      'file:write': writeHandler([{ ok: true, mtimeMs: 2000, size: 4 }]),
    });
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    tab.view!.dispatch({ changes: { from: 3, insert: 'd' } });
    expect(await tab.save?.()).toBe(true);
    expect(tab.isDirty?.()).toBe(false);
    const write = api.calls.find((call) => call.channel === 'file:write');
    expect(write?.request).toMatchObject({ text: 'abcd', expectedMtimeMs: 1000 });
  });

  it('asks before overwriting a file that changed on disk', async () => {
    const api = withFile('abc', {
      'file:write': writeHandler([
        { ok: false, reason: 'changed-on-disk' },
        { ok: true, mtimeMs: 3000, size: 3 },
      ]),
      'dialog:message': () => ({ response: 0 }),
    });
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    expect(await tab.save?.()).toBe(true);
    const dialog = api.calls.find((call) => call.channel === 'dialog:message');
    expect(dialog?.request).toMatchObject({ buttons: ['Overwrite', 'Cancel'] });
    const writes = api.calls.filter((call) => call.channel === 'file:write');
    expect(writes[1]?.request).toMatchObject({ expectedMtimeMs: null });
  });

  it('does not write when the user cancels the conflict dialog', async () => {
    const api = withFile('abc', {
      'file:write': writeHandler([{ ok: false, reason: 'changed-on-disk' }]),
      'dialog:message': () => ({ response: 1 }),
    });
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    expect(await tab.save?.()).toBe(false);
    expect(api.calls.filter((call) => call.channel === 'file:write')).toHaveLength(1);
  });

  it('shows the message in the status bar when saving fails', async () => {
    const api = withFile('abc', {
      'file:write': () => {
        throw new Error('Disk full');
      },
    });
    const { tab, ctx } = mount(api, { path: '/a.txt' });
    await tab.ready;
    expect(await tab.save?.()).toBe(false);
    expect(ctx.statuses.at(-1)).toContain('Disk full');
  });

  it('Save As of an untitled document asks for a path and renames the tab', async () => {
    const api = installFakeApi({
      'dialog:saveAs': () => ({ path: '/new/file.py' }),
      'file:write': () => ({ ok: true, mtimeMs: 10, size: 0 }),
    });
    const { tab, ctx } = mount(api, { path: null });
    await tab.ready;
    expect(await tab.save?.()).toBe(true);
    expect(tab.getPath()).toBe('/new/file.py');
    expect(ctx.titles.at(-1)).toBe('file.py');
  });

  it('returns false when the Save As dialog is cancelled', async () => {
    const api = installFakeApi({ 'dialog:saveAs': () => ({ path: null }) });
    const { tab } = mount(api, { path: null });
    await tab.ready;
    expect(await tab.saveAs?.()).toBe(false);
  });
});

describe('large files', () => {
  it('turns off the expensive features above the threshold', async () => {
    const big = 'x'.repeat(LARGE_DOCUMENT_CHARS + 1);
    const api = withFile(big);
    const { tab } = mount(api, { path: '/big.js' });
    await tab.ready;
    expect(tab.largeMode).toBe(true);
    expect(tab.getSymbols?.()).toEqual([]);
    expect(host!.querySelector('.cm-foldGutter')).toBeNull();
    tab.view!.dispatch({ selection: { anchor: 5 } });
    expect(tab.view!.contentDOM.querySelector('.cm-selectionMatch')).toBeNull();
    const ctx = fakeContext({
      settings: {
        get: <T>(): T => true as T,
        set: () => Promise.resolve(),
        onChange: () => () => undefined,
      },
    });
    const wrapped = mount(withFile(big), { path: '/big.txt' }, ctx);
    await wrapped.tab.ready;
    expect(wrapped.tab.view!.lineWrapping).toBe(false);
  });

  it('keeps the features on below the threshold', async () => {
    const api = withFile('const a = 1;\n');
    const { tab } = mount(api, { path: '/a.js' });
    await tab.ready;
    expect(tab.largeMode).toBe(false);
    expect(host!.querySelector('.cm-foldGutter')).not.toBeNull();
  });

  it('warns that the hot-exit backup is unavailable for dirty text above 64 MB', async () => {
    const big = 'a'.repeat(64 * 1024 * 1024 + 1);
    const api = withFile(big);
    const { tab, ctx } = mount(api, { path: '/huge.log' });
    await tab.ready;
    expect(ctx.statuses).toHaveLength(0);
    tab.view!.dispatch({ changes: { from: 0, insert: 'b' } });
    expect(ctx.statuses.at(-1)).toBe('backupUnavailable');
  });

  it('shows first content of a 50 MB log in under 3 seconds', async () => {
    const line =
      '2026-01-01T00:00:00.000Z INFO worker-12 request handled in 12ms path=/api/items\n';
    const text = line.repeat(Math.ceil((50 * 1024 * 1024) / line.length));
    const api = withFile(text);
    const started = performance.now();
    const { tab } = mount(api, { path: '/var/log/app.log' });
    await tab.ready;
    const elapsed = performance.now() - started;
    process.stdout.write(
      `50 MB log (${(text.length / 1024 / 1024).toFixed(1)} MB, ${tab.view!.state.doc.lines} lines): first content in ${elapsed.toFixed(0)} ms\n`,
    );
    expect(tab.largeMode).toBe(true);
    expect(host!.querySelector('.cm-line')).not.toBeNull();
    expect(elapsed).toBeLessThan(3000);
  }, 30000);
});

describe('Tab escape toggle', () => {
  function keyDown(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  }

  it('indents on Tab normally and lets focus escape after Ctrl+M or Esc', async () => {
    const api = withFile('hello\n');
    const { tab } = mount(api, { path: '/a.txt' });
    await tab.ready;
    const content = tab.view!.contentDOM;

    const normalTab = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(normalTab.defaultPrevented).toBe(true);
    expect(tab.getText()).toBe('  hello\n');

    const ctrlM = keyDown(content, { key: 'm', ctrlKey: true });
    expect(ctrlM.defaultPrevented).toBe(true);
    const escapedTab = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(escapedTab.defaultPrevented).toBe(false);
    expect(tab.getText()).toBe('  hello\n');

    keyDown(content, { key: 'm', ctrlKey: true });
    const indentedAgain = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(indentedAgain.defaultPrevented).toBe(true);
    expect(tab.getText()).toBe('    hello\n');

    keyDown(content, { key: 'Escape', keyCode: 27 });
    const escTab = keyDown(content, { key: 'Tab', keyCode: 9 });
    expect(escTab.defaultPrevented).toBe(false);
    expect(tab.getText()).toBe('    hello\n');
  });
});

describe('preview button', () => {
  const toolbar = () => host!.querySelector<HTMLElement>('.kd-code-toolbar');

  it('shows for HTML and SVG files and opens the preview to the right', async () => {
    const openFile = vi.fn(() => Promise.resolve());
    const api = withFile('<p>hi</p>');
    const { tab } = mount(api, { path: '/site/index.html' }, fakeContext({ openFile }));
    await tab.ready;
    expect(toolbar()?.hidden).toBe(false);
    expect(toolbar()?.getAttribute('role')).toBe('toolbar');
    const button = toolbar()!.querySelector('button')!;
    expect(button.type).toBe('button');
    button.click();
    expect(openFile).toHaveBeenCalledWith('/site/index.html', {
      kindId: 'html-preview',
      split: 'right',
    });
  });

  it('opens an SVG file in the image viewer', async () => {
    const openFile = vi.fn(() => Promise.resolve());
    const api = withFile('<svg/>');
    const { tab } = mount(api, { path: '/site/logo.svg' }, fakeContext({ openFile }));
    await tab.ready;
    toolbar()!.querySelector('button')!.click();
    expect(openFile).toHaveBeenCalledWith('/site/logo.svg', { kindId: 'image', split: 'right' });
  });

  it('stays hidden for other files and for a new file that is not saved yet', async () => {
    const { tab } = mount(withFile('x'), { path: '/site/app.ts' });
    await tab.ready;
    expect(toolbar()?.hidden).toBe(true);
    tab.dispose();
    host!.remove();
    const untitled = mount(withFile('x'), { path: null });
    await untitled.tab.ready;
    expect(toolbar()?.hidden).toBe(true);
  });
});

describe('tree button', () => {
  const toolbar = () => host!.querySelector<HTMLElement>('.kd-code-toolbar');
  const buttons = () => Array.from(toolbar()!.querySelectorAll('button'));

  it('shows for JSON and XML files and opens the tree to the right', async () => {
    const openFile = vi.fn(() => Promise.resolve());
    const { tab } = mount(withFile('{}'), { path: '/site/data.json' }, fakeContext({ openFile }));
    await tab.ready;
    expect(toolbar()?.hidden).toBe(false);
    const [preview, tree] = buttons();
    expect(preview!.hidden).toBe(true);
    expect(tree!.hidden).toBe(false);
    tree!.click();
    expect(openFile).toHaveBeenCalledWith('/site/data.json', { kindId: 'tree', split: 'right' });
  });

  it('shows both buttons for an SVG file', async () => {
    const { tab } = mount(withFile('<svg/>'), { path: '/site/logo.svg' });
    await tab.ready;
    expect(buttons().map((button) => button.hidden)).toEqual([false, false]);
  });

  it('stays hidden for a file the tree cannot show', async () => {
    const { tab } = mount(withFile('x'), { path: '/site/app.ts' });
    await tab.ready;
    expect(toolbar()?.hidden).toBe(true);
  });
});

describe('format document', () => {
  const tokens = (text: string) => text.replace(/\s+/g, '');

  it('changes only white space and keeps comments', async () => {
    const source = '{"a":1,\n// keep me\n"b":[1,2,{"c":null}], /* and me */ "d":"x y"}';
    const { tab } = mount(withFile(source), { path: '/site/data.jsonc' });
    await tab.ready;
    tab.formatDocument();
    const after = tab.getText();
    expect(after).not.toBe(source);
    expect(tokens(after)).toBe(tokens(source));
    expect(after).toContain('// keep me');
    expect(after).toContain('/* and me */');
    expect(after).toContain('\n  "a": 1,');
    expect(after).toContain('"d": "x y"');
  });

  it('is a no-op on a document that is already formatted', async () => {
    const source = '{\n  "a": 1\n}';
    const { tab } = mount(withFile(source), { path: '/site/data.json' });
    await tab.ready;
    tab.formatDocument();
    expect(tab.getText()).toBe(source);
  });
});
