import {
  type ActiveTab,
  type Command,
  type FileHandler,
  type RendererRegistry,
  type SettingDefinition,
  type TabContext,
  type TabInstance,
  type TabKind,
  unavailableWorkbenchServices,
  type WorkbenchServices,
} from '@kentedesk/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryApi } from './memory-api';
import { rendererModule } from './renderer';
import {
  controllerOf,
  createMarkdownTabKind,
  getLiveEditor,
  type MarkdownTabState,
  WORD_COUNT_ITEM,
} from './tab-kind';

interface Harness {
  api: MemoryApi;
  kind: TabKind<MarkdownTabState>;
  titles: string[];
  dirty: boolean[];
  status: Map<string, string | null>;
  messages: Array<string | null>;
  context: TabContext;
}

const mounted: TabInstance<MarkdownTabState>[] = [];

function harness(services: Partial<WorkbenchServices> = {}): Harness {
  const api = new MemoryApi();
  const titles: string[] = [];
  const dirty: boolean[] = [];
  const status = new Map<string, string | null>();
  const messages: Array<string | null> = [];
  const context: TabContext = {
    tabId: 't1',
    setTitle: (title) => titles.push(title),
    setDirty: (value) => dirty.push(value),
    symbolsChanged: () => {},
    stateChanged: () => {},
    services: unavailableWorkbenchServices({
      setStatusItem: (id, text) => status.set(id, text),
      showStatus: (message) => messages.push(message),
      ...services,
    }),
    t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  };
  return {
    api,
    kind: createMarkdownTabKind({ api: () => api }),
    titles,
    dirty,
    status,
    messages,
    context,
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 5000) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function render(h: Harness, state: MarkdownTabState): TabInstance<MarkdownTabState> {
  const host = document.createElement('div');
  document.body.append(host);
  const instance = h.kind.render(host, state, h.context);
  mounted.push(instance);
  return instance;
}

async function renderLive(h: Harness, text: string, path: string | null = null) {
  const state = h.kind.create(path ? { path } : {});
  if (path === null) h.api.buffers.set(state.bufferId, { text, dirty: false });
  else
    h.api.handle('file:read', () => ({
      text,
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
      mtimeMs: 100,
      size: text.length,
    }));
  const instance = render(h, state);
  await waitFor(() => getLiveEditor(state.bufferId) !== undefined);
  return { state, instance, editor: getLiveEditor(state.bufferId)! };
}

afterEach(async () => {
  for (const instance of mounted.splice(0)) instance.dispose();
  await new Promise((resolve) => setTimeout(resolve, 20));
  document.body.innerHTML = '';
});

describe('markdown tab state', () => {
  it('creates a document state with defaults and a starting location', () => {
    const kind = createMarkdownTabKind({ api: () => new MemoryApi() });
    const init = { path: '/notes/a.md', location: { line: 4 } };
    const state = kind.create(init as Partial<MarkdownTabState>);
    expect(state).toMatchObject({
      path: '/notes/a.md',
      mode: 'live',
      focusMode: false,
      typewriterMode: false,
      encoding: 'utf-8',
      selection: { line: 4, column: 1 },
    });
    expect(state.bufferId).not.toBe('');
  });

  it('migrates state saved by the first version', () => {
    const kind = createMarkdownTabKind({ api: () => new MemoryApi() });
    expect(kind.restore({ bufferId: 'b1', path: '/a.md', scrollTop: 4 })).toMatchObject({
      bufferId: 'b1',
      path: '/a.md',
      scrollTop: 4,
      mode: 'live',
      diskMtimeMs: null,
    });
    expect(() => kind.restore({ path: 'a.md' })).toThrow();
  });
});

describe('markdown tab', () => {
  it('shows the buffer text and sets the title', async () => {
    const h = harness();
    const { instance } = await renderLive(h, '# Hello\n\n- one\n');
    expect(h.titles).toEqual(['untitled']);
    expect(document.querySelector('h1')?.textContent).toBe('Hello');
    expect(instance.getText?.()).toBe('# Hello\n\n- one\n');
    expect(instance.getPath?.()).toBeNull();
  });

  it('reads the file when there is no unsaved buffer', async () => {
    const h = harness();
    const { instance } = await renderLive(h, '# From disk\n', '/docs/b.md');
    expect(h.titles.at(-1)).toBe('b.md');
    expect(instance.getText?.()).toBe('# From disk\n');
    expect(instance.isDirty?.()).toBe(false);
  });

  it('marks the tab dirty on an edit and backs up the text', async () => {
    const h = harness();
    const { state, instance, editor } = await renderLive(h, 'text\n');
    editor.view.dispatch(editor.view.state.tr.insertText('!', 5));
    expect(instance.isDirty?.()).toBe(true);
    expect(h.dirty).toContain(true);
    instance.serialize();
    await waitFor(() => h.api.buffers.get(state.bufferId)?.text === 'text!\n');
  });

  it('lists headings with their lines', async () => {
    const h = harness();
    const { instance } = await renderLive(h, '# One\n\ntext\n\n## Two\n');
    expect(instance.getSymbols?.()).toEqual([
      { name: 'One', level: 1, kind: 'heading', location: { line: 1, column: 1 } },
      { name: 'Two', level: 2, kind: 'heading', location: { line: 5, column: 1 } },
    ]);
  });

  it('switches to source mode and back, keeping text and cursor line', async () => {
    const h = harness();
    const { instance } = await renderLive(h, '# One\n\npara\n\n## Two\n\nlast\n');
    instance.reveal?.({ line: 5 });
    const controller = controllerOf(instance)!;
    await controller.toggleSourceMode();
    expect(controller.mode).toBe('source');
    const source = controller.sourceEditor()!;
    expect(source.getText()).toBe('# One\n\npara\n\n## Two\n\nlast\n');
    expect(source.getCursor().line).toBe(5);
    expect(instance.serialize().mode).toBe('source');
    expect(instance.isDirty?.()).toBe(false);

    source.view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(instance.isDirty?.()).toBe(true);
    source.reveal(7);
    await controller.toggleSourceMode();
    expect(controller.mode).toBe('live');
    expect(instance.getText?.()).toBe('x# One\n\npara\n\n## Two\n\nlast\n');
    const view = controller.liveEditor()!.view;
    expect(view.state.selection.$head.parent.textContent).toBe('last');
  });

  it('toggles focus and typewriter mode in the saved state', async () => {
    const h = harness();
    const { instance } = await renderLive(h, 'text\n');
    const controller = controllerOf(instance)!;
    controller.toggleFocusMode();
    controller.toggleTypewriterMode();
    expect(instance.serialize()).toMatchObject({ focusMode: true, typewriterMode: true });
    expect(document.querySelector('.kd-markdown')?.classList.contains('kd-focus')).toBe(true);
  });

  it('offers reload or keep when the file changes on disk', async () => {
    const h = harness();
    const { instance } = await renderLive(h, 'old\n', '/docs/c.md');
    h.api.handle('file:read', () => ({
      text: 'new\n',
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
      mtimeMs: 200,
      size: 4,
    }));
    h.api.emit('file:changed', { path: '/docs/c.md', change: 'changed', mtimeMs: 200 });
    const bar = document.querySelector<HTMLElement>('.kd-md-bar')!;
    expect(bar.hidden).toBe(false);
    expect(bar.getAttribute('role')).toBe('alert');
    const buttons = [...bar.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['reload', 'keepMine']);
    buttons[0]!.click();
    await waitFor(() => instance.getText?.() === 'new\n');
    expect(bar.hidden).toBe(true);
    expect(instance.isDirty?.()).toBe(false);

    h.api.emit('file:changed', { path: '/docs/c.md', change: 'deleted', mtimeMs: 0 });
    const keep = [...bar.querySelectorAll('button')];
    expect(keep.map((b) => b.textContent)).toEqual(['keep']);
    keep[0]!.click();
    expect(instance.isDirty?.()).toBe(true);
  });

  it('asks before overwriting a file that changed on disk', async () => {
    const h = harness();
    const { instance } = await renderLive(h, 'text\n', '/docs/d.md');
    const writes: Array<number | null> = [];
    h.api.handle('file:write', ({ expectedMtimeMs }) => {
      writes.push(expectedMtimeMs);
      return expectedMtimeMs === null
        ? { ok: true, mtimeMs: 300, size: 5 }
        : { ok: false, reason: 'changed-on-disk' };
    });
    h.api.handle('dialog:message', () => ({ response: 0 }));
    expect(await instance.save?.()).toBe(true);
    expect(writes).toEqual([100, null]);

    h.api.handle('dialog:message', () => ({ response: 1 }));
    writes.length = 0;
    h.api.handle('file:write', ({ expectedMtimeMs }) => {
      writes.push(expectedMtimeMs);
      return { ok: false, reason: 'changed-on-disk' };
    });
    expect(await instance.save?.()).toBe(false);
    expect(writes).toEqual([300]);
  });

  it('shows the word count while it is the active tab', async () => {
    let active: ActiveTab | null = null;
    const listeners: Array<(tab: ActiveTab | null) => void> = [];
    const h = harness({
      activeTab: () => active,
      onActiveTabChange: (listener) => {
        listeners.push(listener);
        return () => {};
      },
    });
    const { instance } = await renderLive(h, 'one two three\n');
    active = { tabId: 't1', kindId: 'markdown', title: 'x', instance };
    for (const listener of listeners) listener(active);
    expect(h.status.get(WORD_COUNT_ITEM)).toBe('wordCount {"words":3,"characters":13}');
    active = { tabId: 't2', kindId: 'code', title: 'y', instance: null };
    for (const listener of listeners) listener(active);
    expect(h.status.get(WORD_COUNT_ITEM)).toBeNull();
  });

  it('asks to save an untitled document before adding images', async () => {
    const h = harness();
    const { instance } = await renderLive(h, 'text\n');
    const controller = controllerOf(instance)!;
    await controller.toggleSourceMode();
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const file = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
    Object.defineProperty(event, 'clipboardData', { value: { files: [file] } });
    controller.sourceEditor()!.view.contentDOM.dispatchEvent(event);
    expect(h.messages).toEqual(['saveBeforeImages']);
  });

  it('saves a pasted image next to the document and links it', async () => {
    const h = harness();
    const { instance } = await renderLive(h, 'text\n', '/docs/e.md');
    h.api.handle('file:writeAsset', ({ fileName }) => ({ relativePath: `assets/${fileName}` }));
    const controller = controllerOf(instance)!;
    await controller.toggleSourceMode();
    const source = controller.sourceEditor()!;
    source.reveal(1, 5);
    const event = new Event('paste', { bubbles: true, cancelable: true });
    const file = new File([new Uint8Array([1, 2])], 'clip.png', { type: 'image/png' });
    Object.defineProperty(event, 'clipboardData', { value: { files: [file] } });
    source.view.contentDOM.dispatchEvent(event);
    await waitFor(() => source.getText().includes('!['));
    expect(source.getText()).toMatch(
      /^text!\[image-\d{8}-\d{6}\]\(assets\/image-\d{8}-\d{6}\.png\)\n$/,
    );
    const call = h.api.calls.find((c) => c.channel === 'file:writeAsset');
    expect(call?.request).toMatchObject({ documentPath: '/docs/e.md' });
  });
});

describe('renderer module', () => {
  it('registers the kind, commands, settings and file handler', () => {
    const kinds: string[] = [];
    const commands: Command[] = [];
    const settings: SettingDefinition<unknown>[] = [];
    const handlers: FileHandler[] = [];
    const registry: RendererRegistry = {
      registerTabKind: (kind) => kinds.push(kind.id),
      registerCommand: (command) => commands.push(command),
      registerSetting: (setting) => settings.push(setting as SettingDefinition<unknown>),
      registerTranslations: () => {},
      registerFileHandler: (handler) => handlers.push(handler),
      registerSidebarView: () => {},
    };
    rendererModule.register(registry);
    expect(kinds).toEqual(['markdown']);
    expect(settings.map((s) => s.key)).toEqual(['markdown.theme', 'markdown.remoteImages.allowed']);
    expect(commands.map((c) => c.id)).toContain('markdown.toggleSourceMode');
    expect(commands.find((c) => c.id === 'markdown.toggleSourceMode')?.keybinding).toBe(
      'CmdOrCtrl+/',
    );
    for (const command of commands) expect(command.titleKey).toMatch(/^editor-md(-export)?:/);
    const handler = handlers[0]!;
    expect(handler).toMatchObject({ kindId: 'markdown', priority: 10 });
    expect(handler.extensions).toContain('mkdn');
    expect(handler.createInit('/a.md', { line: 3 })).toEqual({
      path: '/a.md',
      location: { line: 3 },
    });
  });

  it('enables Markdown commands only for Markdown tabs', () => {
    const commands: Command[] = [];
    rendererModule.register({
      registerTabKind: () => {},
      registerCommand: (command) => commands.push(command),
      registerSetting: () => {},
      registerTranslations: () => {},
      registerFileHandler: () => {},
      registerSidebarView: () => {},
    });
    const toggle = commands.find((c) => c.id === 'markdown.toggleSourceMode')!;
    const tab = (kindId: string) =>
      unavailableWorkbenchServices({
        activeTab: () => ({ tabId: 'x', kindId, title: 'x', instance: null }),
      });
    expect(toggle.enabled?.(tab('markdown'))).toBe(true);
    expect(toggle.enabled?.(tab('code'))).toBe(false);
  });
});
