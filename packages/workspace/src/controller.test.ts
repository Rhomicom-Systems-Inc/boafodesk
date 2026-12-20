// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DockviewApi } from 'dockview-react';
import type {
  BoafodeskApi,
  CloseRisk,
  Command,
  FileHandler,
  TabContext,
  TabInstance,
  TabKind,
  WindowSession,
} from '@boafodesk/contracts';
import { createWorkbenchCommands } from './commands';
import { WorkbenchController } from './controller';
import { tabSettingDefinitions } from './tab-settings';

interface FakePanel {
  id: string;
  closed: boolean;
  params: Record<string, unknown>;
  group: { id: string; panels: FakePanel[] };
  api: {
    setActive(): void;
    close(): void;
    setTitle(): void;
    updateParameters(params: Record<string, unknown>): void;
  };
}

/** Just enough of DockviewApi for the controller's tab and session code. */
function fakeApi() {
  const panels: FakePanel[] = [];
  let active: FakePanel | null = null;
  const activeListeners = new Set<(event: { panel: FakePanel | undefined }) => void>();
  const removeListeners = new Set<(panel: FakePanel) => void>();
  const moveListeners = new Set<(event: { panel: FakePanel; from: unknown }) => void>();
  const layoutListeners = new Set<() => void>();
  const group = { id: 'group-1', panels };
  const api = {
    panels,
    get activePanel() {
      return active;
    },
    activeGroup: null as { id: string; panels: FakePanel[] } | null,
    groups: [group],
    addCalls: [] as unknown[],
    addPanel(options: {
      id: string;
      params?: Record<string, unknown>;
      position?: { index?: number };
    }) {
      api.addCalls.push(options);
      const { id } = options;
      const panel: FakePanel = {
        id,
        closed: false,
        params: { ...(options.params ?? {}) },
        group,
        api: {
          setActive: () => {
            active = panel;
            for (const listener of activeListeners) listener({ panel });
          },
          close: () => {
            panel.closed = true;
            const index = panels.indexOf(panel);
            if (index >= 0) panels.splice(index, 1);
            if (active === panel) active = panels.at(-1) ?? null;
            for (const listener of removeListeners) listener(panel);
            for (const listener of activeListeners) listener({ panel: active ?? undefined });
          },
          setTitle: () => undefined,
          updateParameters: (params) => {
            panel.params = { ...panel.params, ...params };
          },
        },
      };
      panels.splice(options.position?.index ?? panels.length, 0, panel);
      active = panel;
      return panel;
    },
    getPanel: (id: string) => panels.find((p) => p.id === id),
    removePanel: (panel: FakePanel) => {
      const index = panels.indexOf(panel);
      if (index >= 0) panels.splice(index, 1);
      if (active === panel) active = panels.at(-1) ?? null;
    },
    onDidRemovePanel: (listener: (panel: FakePanel) => void) => {
      removeListeners.add(listener);
      return { dispose: () => removeListeners.delete(listener) };
    },
    onDidActivePanelChange: (listener: (event: { panel: FakePanel | undefined }) => void) => {
      activeListeners.add(listener);
      return { dispose: () => activeListeners.delete(listener) };
    },
    onDidMovePanel: (listener: (event: { panel: FakePanel; from: unknown }) => void) => {
      moveListeners.add(listener);
      return { dispose: () => moveListeners.delete(listener) };
    },
    onDidLayoutChange: (listener: () => void) => {
      layoutListeners.add(listener);
      return { dispose: () => layoutListeners.delete(listener) };
    },
    layoutChanged: () => layoutListeners.forEach((listener) => listener()),
    /** Reports a move, as dockview does after it has changed the layout. */
    moved: (panel: FakePanel, from: unknown = group) =>
      moveListeners.forEach((listener) => listener({ panel, from })),
    toJSON: () => ({}),
    fromJSON: () => undefined,
    clear: () => undefined,
  };
  return api;
}

type Handler = (request: unknown) => unknown;

function fakeIpc(handlers: Record<string, Handler>) {
  const calls: { channel: string; request: unknown }[] = [];
  const listeners = new Map<string, (payload: unknown) => void>();
  const ipc = {
    windowId: 1,
    platform: 'darwin',
    grantDroppedFiles: async () => [],
    on: (channel: string, listener: (payload: unknown) => void) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
    invoke: async (channel: string, request?: unknown) => {
      calls.push({ channel, request });
      const handler = handlers[channel];
      return handler ? handler(request) : undefined;
    },
  };
  const emit = (channel: string, payload: unknown): void => listeners.get(channel)?.(payload);
  return { ipc: ipc as unknown as BoafodeskApi, calls, emit };
}

const textKind = (
  instance: Partial<TabInstance<{ bufferId: string }>> = {},
): TabKind<{ bufferId: string }> => ({
  id: 'text',
  titleKey: 'text',
  stateSchema: z.object({ bufferId: z.string() }),
  create: () => ({ bufferId: 'new' }),
  restore: (saved) => saved as { bufferId: string },
  render: (_host, state) => ({
    serialize: () => state,
    dispose: () => undefined,
    ...instance,
  }),
});

const session = (...bufferIds: string[]): WindowSession => ({
  layout: null,
  tabs: bufferIds.map((bufferId) => ({
    id: `tab-${bufferId}`,
    kind: 'text',
    title: bufferId,
    state: { bufferId },
  })),
  activeTabId: null,
  sidebarView: null,
  dirtyTabs: 0,
});

async function setup(options: {
  session: WindowSession | null;
  dirtyBuffers?: string[];
  dialogResponse?: number;
  crashed?: boolean;
  kind?: TabKind<{ bufferId: string }>;
  transfer?: Handler;
  commands?: readonly Command[];
  handlers?: Record<string, Handler>;
  fileHandlers?: readonly FileHandler[];
  /** More tab kinds, beside `kind`. */
  kinds?: readonly TabKind<unknown>[];
}) {
  const dirty = new Set(options.dirtyBuffers ?? []);
  const { ipc, calls, emit } = fakeIpc({
    'settings:getAll': () => ({}),
    'project:list': () => [],
    'session:get': () => options.session,
    'window:getDistractionFree': () => ({ enabled: false }),
    'window:getCrashed': () => ({ crashed: options.crashed ?? false }),
    'buffer:get': (request) => {
      const { bufferId } = request as { bufferId: string };
      return { text: '', dirty: dirty.has(bufferId) };
    },
    'dialog:message': () => ({ response: options.dialogResponse ?? 0 }),
    'tab:transfer': options.transfer ?? (() => ({ windowId: 2 })),
    'window:mergeAll': () => ({ windows: 2, failed: 0 }),
    ...options.handlers,
  });
  const kind = options.kind ?? textKind();
  const controller = new WorkbenchController(
    {
      kinds: new Map([
        [kind.id, kind as TabKind<unknown>],
        ...(options.kinds ?? []).map((extra) => [extra.id, extra] as const),
      ]),
      commands: new Map((options.commands ?? []).map((command) => [command.id, command])),
      fileHandlers: options.fileHandlers ?? [],
      sidebarViews: new Map(),
      settings: new Map(tabSettingDefinitions.map((setting) => [setting.key, setting])),
      translate: (_namespace, key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
    },
    ipc,
  );
  const api = fakeApi();
  controller.connect();
  controller.setApi(api as unknown as DockviewApi);
  await vi.waitFor(() => expect(calls.some((c) => c.channel === 'window:ready')).toBe(true));
  const invoked = (channel: string) => calls.filter((c) => c.channel === channel);
  return { controller, api, invoked, emit };
}

describe('WorkbenchController closing', () => {
  it('asks before closing a tab that never rendered but has a dirty buffer', async () => {
    const { controller, api, invoked } = await setup({
      session: session('b1'),
      dirtyBuffers: ['b1'],
      dialogResponse: 1,
    });
    await controller.requestClose('tab-b1');
    const [prompt] = invoked('dialog:message');
    expect((prompt?.request as { buttons: string[] }).buttons).toEqual(['dontSave', 'cancel']);
    expect(api.getPanel('tab-b1')).toBeDefined();
  });

  it('closes a clean unrendered tab without asking', async () => {
    const { controller, api, invoked } = await setup({ session: session('b1') });
    await controller.requestClose('tab-b1');
    expect(invoked('dialog:message')).toHaveLength(0);
    expect(api.getPanel('tab-b1')).toBeUndefined();
  });

  it('Save All stops at a dirty tab it cannot save and keeps the window open', async () => {
    const { controller, invoked } = await setup({
      session: session('b1'),
      dirtyBuffers: ['b1'],
      dialogResponse: 0,
    });
    await controller.confirmWindowClose();
    expect(invoked('dialog:message')).toHaveLength(1);
    expect(invoked('window:close')).toHaveLength(0);
    expect(controller.getSnapshot().message).toMatch(/^cannotSaveAll /);
  });

  it("Don't save closes the window with unsaved unrendered tabs", async () => {
    const { controller, invoked } = await setup({
      session: session('b1'),
      dirtyBuffers: ['b1'],
      dialogResponse: 1,
    });
    await controller.confirmWindowClose();
    expect(invoked('window:close')).toHaveLength(1);
  });

  it('closes the window with CmdOrCtrl+W when it has no tabs', async () => {
    const { controller, invoked } = await setup({ session: null });
    await controller.runCommand('workspace.closeTab');
    expect(invoked('session:update')).toHaveLength(1);
    expect(invoked('window:close')).toHaveLength(1);
  });
});

describe('WorkbenchController crash placeholders', () => {
  it('restores tabs of a crashed window without running kind code until asked', async () => {
    const kind = textKind();
    const render = vi.spyOn(kind, 'render');
    const restore = vi.spyOn(kind, 'restore');
    const { controller } = await setup({ session: session('b1'), crashed: true, kind });
    const container = document.createElement('div');
    controller.attach('tab-b1', container);
    expect(render).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(controller.snapshot()?.tabs[0]?.state).toEqual({ bufferId: 'b1' });
    const load = container.querySelector('button');
    expect(load?.textContent).toBe('loadTab');
    load?.click();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);
  });
});

describe('WorkbenchController opening tabs', () => {
  it('resolves whenRestored after the session is restored', async () => {
    const { controller } = await setup({ session: session('b1') });
    await expect(controller.whenRestored()).resolves.toBeUndefined();
    expect(controller.listTabs().map((tab) => tab.tabId)).toEqual(['tab-b1']);
  });

  it('opens a tab at the front of the first group when asked', async () => {
    const { controller, api } = await setup({ session: null });
    controller.openTab('text', undefined, undefined, undefined, true);
    expect(api.addCalls.at(-1)).toMatchObject({
      position: { referenceGroup: { id: 'group-1' }, direction: 'within', index: 0 },
    });
    controller.openTab('text');
    expect(api.addCalls.at(-1)).not.toHaveProperty('position');
  });

  it('opens a background tab as inactive, and other tabs as active', async () => {
    const { controller, api } = await setup({ session: null });
    controller.openTab('text', undefined, undefined, undefined, true, true);
    expect(api.addCalls.at(-1)).toMatchObject({ inactive: true });
    controller.openTab('text');
    expect(api.addCalls.at(-1)).not.toHaveProperty('inactive');
  });
});

/** A text kind whose tabs report the close risks given for their buffer. */
const riskyKind = (risks: Record<string, CloseRisk[]>): TabKind<{ bufferId: string }> => ({
  ...textKind(),
  render: (_host, state) => ({
    serialize: () => state,
    dispose: () => undefined,
    closeRisks: () => risks[state.bufferId] ?? [],
  }),
});

const render = (controller: WorkbenchController, ...tabIds: string[]): void => {
  for (const tabId of tabIds) controller.attach(tabId, document.createElement('div'));
};

describe('WorkbenchController bulk close', () => {
  it('closes the tabs to the right after one dialog listing unsaved tabs and risks', async () => {
    const kind = riskyKind({ b4: [{ kind: 'ssh', label: 'connected' }] });
    const { controller, api, invoked } = await setup({
      session: session('b1', 'b2', 'b3', 'b4'),
      dirtyBuffers: ['b2', 'b3'],
      dialogResponse: 1,
      kind,
    });
    // b2 and b3 stay unrendered, so their unsaved state comes from their buffers.
    render(controller, 'tab-b1', 'tab-b4');
    await controller.requestCloseRange('tab-b1', 'right');
    const prompts = invoked('dialog:message');
    expect(prompts).toHaveLength(1);
    const request = prompts[0]?.request as { message: string; detail: string; buttons: string[] };
    expect(request.message).toBe('closeTabsMessage {"count":3}');
    expect(request.detail.split('\n')).toEqual([
      'closeLossUnsaved {"title":"b2"}',
      'closeLossUnsaved {"title":"b3"}',
      'closeLossRisk {"title":"b4","label":"connected"}',
    ]);
    expect(request.buttons).toEqual(['saveAllAndClose', 'closeWithoutSaving', 'cancel']);
    expect(api.panels.map((panel) => panel.id)).toEqual(['tab-b1']);
  });

  it('keeps every tab when the dialog is cancelled', async () => {
    const { controller, api } = await setup({
      session: session('b1', 'b2', 'b3'),
      dirtyBuffers: ['b3'],
      dialogResponse: 2,
    });
    await controller.requestCloseRange('tab-b2', 'others');
    expect(api.panels).toHaveLength(3);
  });

  it('closes others without asking when nothing would be lost', async () => {
    const { controller, api, invoked } = await setup({ session: session('b1', 'b2', 'b3') });
    await controller.requestCloseRange('tab-b2', 'others');
    expect(invoked('dialog:message')).toHaveLength(0);
    expect(api.panels.map((panel) => panel.id)).toEqual(['tab-b2']);
  });

  it('offers only Close and Cancel when tabs have risks but no unsaved changes', async () => {
    const kind = riskyKind({ b1: [{ kind: 'process', label: 'top is running' }] });
    const { controller, api, invoked } = await setup({
      session: session('b1', 'b2'),
      dialogResponse: 1,
      kind,
    });
    render(controller, 'tab-b1', 'tab-b2');
    await controller.requestCloseRange('tab-b2', 'left');
    const request = invoked('dialog:message')[0]?.request as { buttons: string[] };
    expect(request.buttons).toEqual(['close', 'cancel']);
    expect(api.panels).toHaveLength(2);
  });

  it('asks before closing a single clean tab that has a risk', async () => {
    const kind = riskyKind({ b1: [{ kind: 'transfer', label: '2 transfers' }] });
    const { controller, api, invoked } = await setup({
      session: session('b1'),
      dialogResponse: 0,
      kind,
    });
    render(controller, 'tab-b1');
    await controller.requestClose('tab-b1');
    expect(invoked('dialog:message')).toHaveLength(1);
    expect(api.panels).toHaveLength(0);
  });

  it('counts neighbors within the group', async () => {
    const { controller } = await setup({ session: session('b1', 'b2', 'b3') });
    expect(controller.tabNeighbors('tab-b1')).toEqual({ left: 0, right: 2 });
    expect(controller.tabNeighbors('tab-b3')).toEqual({ left: 2, right: 0 });
  });
});

describe('WorkbenchController merging windows', () => {
  it('moves every tab in order to the target and then closes the window', async () => {
    const moved: string[] = [];
    const { controller, api, invoked } = await setup({
      session: session('b1', 'b2', 'b3'),
      transfer: (request) => {
        const { tab, targetWindowId } = request as { tab: { id: string }; targetWindowId: number };
        expect(targetWindowId).toBe(5);
        moved.push(tab.id);
        return { windowId: 5 };
      },
    });
    await controller.mergeInto(5);
    expect(moved).toEqual(['tab-b1', 'tab-b2', 'tab-b3']);
    expect(api.panels).toHaveLength(0);
    expect(invoked('window:close')).toHaveLength(1);
  });

  it('stops and keeps the window open when a move is refused', async () => {
    const { controller, api, invoked } = await setup({
      session: session('b1', 'b2'),
      transfer: () => {
        throw new Error('no');
      },
    });
    await controller.mergeInto(5);
    expect(api.panels).toHaveLength(2);
    expect(invoked('window:close')).toHaveLength(0);
  });

  it('closes an empty window that is asked to merge', async () => {
    const { controller, invoked } = await setup({ session: null });
    await controller.mergeInto(5);
    expect(invoked('window:close')).toHaveLength(1);
  });

  it('reports how many windows merged', async () => {
    const { controller } = await setup({ session: null });
    await controller.mergeWindows();
    expect(controller.getSnapshot().message).toBe('mergeDone {"count":2}');
  });

  it('reports a merge started from the app menu', async () => {
    const { controller, emit } = await setup({ session: null });
    emit('window:mergeDone', { windows: 0, failed: 1 });
    expect(controller.getSnapshot().message).toBe('mergeFailed {"count":1}');
  });
});

describe('WorkbenchController active tab chrome', () => {
  it('tracks activeTabTitle across open, title update, switch, and close', async () => {
    const { controller, api } = await setup({ session: session('first', 'second') });
    expect(controller.getSnapshot().activeTabTitle).toBe('second');

    api.getPanel('tab-first')?.api.setActive();
    expect(controller.getSnapshot().activeTabTitle).toBe('first');

    let setTitle: ((title: string) => void) | undefined;
    let setDirty: ((dirty: boolean) => void) | undefined;
    const capturingKind: TabKind<{ bufferId: string }> = {
      ...textKind(),
      render: (_host, state, ctx) => {
        setTitle = ctx.setTitle;
        setDirty = ctx.setDirty;
        return { serialize: () => state, dispose: () => undefined };
      },
    };
    const captured = await setup({ session: null, kind: capturingKind });
    const openedId = captured.controller.openTab('text', undefined, 'draft.txt');
    expect(captured.controller.getSnapshot().activeTabTitle).toBe('draft.txt');
    expect(captured.controller.tabKindId(openedId)).toBe('text');

    captured.controller.attach(openedId, document.createElement('div'));
    setTitle?.('renamed.txt');
    expect(captured.controller.getSnapshot().activeTabTitle).toBe('renamed.txt');

    setDirty?.(true);
    expect(captured.api.getPanel(openedId)?.params).toEqual({
      tabId: openedId,
      kindId: 'text',
      dirty: true,
      preview: false,
    });

    captured.controller.close(openedId);
    expect(captured.controller.getSnapshot().activeTabTitle).toBeNull();
  });
});

describe('WorkbenchController menu commands', () => {
  it('runs the command an application menu item names', async () => {
    const run = vi.fn();
    const { emit } = await setup({
      session: null,
      commands: [{ id: 'settings.open', titleKey: 'settings:open', run }],
    });
    emit('app:command', { commandId: 'settings.open' });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });
});

describe('WorkbenchController opening and saving files', () => {
  /** Text tabs whose buffer id is the file path, or "untitled-..." for a new document. */
  const fileHandler: FileHandler = {
    kindId: 'text',
    priority: 1,
    extensions: '*',
    createInit: (path) => ({ bufferId: path }),
    pathOf: (state) => {
      const { bufferId } = state as { bufferId: string };
      return bufferId.startsWith('/') ? bufferId : null;
    },
  };
  const fileKind = (save: (bufferId: string) => Promise<boolean>) => ({
    ...textKind(),
    create: (init?: { bufferId: string }) => ({ bufferId: init?.bufferId ?? 'new' }),
    render: (_host: HTMLElement, state: { bufferId: string }) => ({
      serialize: () => state,
      dispose: () => undefined,
      isDirty: () => true,
      getPath: () => (state.bufferId.startsWith('/') ? state.bufferId : null),
      save: () => save(state.bufferId),
    }),
  });
  const files = (...missing: string[]): Record<string, Handler> => ({
    'file:stat': (request) => {
      const { path } = request as { path: string };
      return missing.includes(path) ? null : { isFile: true, size: 10 };
    },
  });

  it('opens files from the OS and puts each one that opened on the recent list', async () => {
    const { controller, emit, invoked } = await setup({
      session: null,
      fileHandlers: [fileHandler],
      handlers: files('/gone.md'),
    });
    emit('app:openFiles', { paths: ['/a.md', '/gone.md', '/b.txt'] });
    await vi.waitFor(() => expect(invoked('recent:opened')).toHaveLength(2));
    expect(invoked('recent:opened').map((call) => call.request)).toEqual([
      { path: '/a.md' },
      { path: '/b.txt' },
    ]);
    expect(controller.listTabs().map((tab) => tab.title)).toEqual(['a.md', 'b.txt']);
    expect(controller.getSnapshot().message).toMatch(/^notAFile /);
  });

  it('shows the too-large message and opens nothing for a file over a final handler limit', async () => {
    const viewer: FileHandler = {
      ...fileHandler,
      priority: 5,
      extensions: ['pdf'],
      maxBytes: 5,
      finalWhenTooLarge: true,
    };
    const { controller, invoked } = await setup({
      session: null,
      fileHandlers: [viewer, fileHandler],
      handlers: files(),
    });
    await controller.openPicked(['/big.pdf']);
    expect(controller.listTabs()).toHaveLength(0);
    expect(controller.getSnapshot().message).toMatch(/^fileTooLarge /);
    expect(invoked('recent:opened')).toHaveLength(0);
  });

  describe('the binary view in place of a refusal', () => {
    const binaryKind = { ...textKind(), id: 'binary' } as unknown as TabKind<unknown>;
    const pdfKind = { ...textKind(), id: 'pdf' } as unknown as TabKind<unknown>;
    const binaryHandler: FileHandler = {
      ...fileHandler,
      kindId: 'binary',
      priority: -100,
      extensions: '*',
    };
    const textHandler: FileHandler = { ...fileHandler, maxBytes: 100, readsText: true };
    const pdfViewer: FileHandler = {
      ...fileHandler,
      kindId: 'pdf',
      priority: 5,
      extensions: ['pdf'],
      maxBytes: 5,
      finalWhenTooLarge: true,
    };
    const stats = (
      entries: Record<string, { size: number; looksBinary?: boolean }>,
    ): Record<string, Handler> => ({
      'file:stat': (request) => {
        const entry = entries[(request as { path: string }).path];
        return entry ? { isFile: true, ...entry } : null;
      },
    });
    const open = (entries: Record<string, { size: number; looksBinary?: boolean }>) =>
      setup({
        session: null,
        kinds: [binaryKind, pdfKind],
        fileHandlers: [pdfViewer, textHandler, binaryHandler],
        handlers: stats(entries),
      });

    it('opens a file over a final viewer limit in the binary view and says why', async () => {
      const { controller } = await open({ '/big.pdf': { size: 10 } });
      await controller.openPicked(['/big.pdf']);
      expect(controller.listTabs().map((tab) => tab.kindId)).toEqual(['binary']);
      expect(controller.getSnapshot().message).toBe(
        'openedBinaryTooLarge {"name":"big.pdf","limit":"5 bytes","kind":"text"}',
      );
    });

    it('opens binary content in the binary view unless a kind was asked for', async () => {
      const { controller } = await open({ '/image.txt': { size: 10, looksBinary: true } });
      await controller.openFile('/image.txt');
      expect(controller.listTabs().map((tab) => tab.kindId)).toEqual(['binary']);
      expect(controller.getSnapshot().message).toBe('openedBinaryContent {"name":"image.txt"}');
      await controller.openFile('/image.txt', { kindId: 'text' });
      expect(controller.listTabs().map((tab) => tab.kindId)).toEqual(['binary', 'text']);
    });

    it('keeps a handler that does not read text for binary content', async () => {
      const { controller } = await open({ '/doc.pdf': { size: 3, looksBinary: true } });
      await controller.openFile('/doc.pdf');
      expect(controller.listTabs().map((tab) => tab.kindId)).toEqual(['pdf']);
    });

    it('says why when the binary view wins because the editor refused the size', async () => {
      const { controller } = await open({ '/huge.log': { size: 1000 } });
      await controller.openFile('/huge.log');
      expect(controller.listTabs().map((tab) => tab.kindId)).toEqual(['binary']);
      expect(controller.getSnapshot().message).toBe(
        'openedBinaryTooLarge {"name":"huge.log","limit":"100 bytes","kind":"text"}',
      );
    });

    it('opens a text file as text and says nothing', async () => {
      const { controller } = await open({ '/notes.txt': { size: 10, looksBinary: false } });
      await controller.openFile('/notes.txt');
      expect(controller.listTabs().map((tab) => tab.kindId)).toEqual(['text']);
      expect(controller.getSnapshot().message).toBeNull();
    });
  });

  it('offers Open with for the active tab file and opens the chosen kind', async () => {
    const { controller } = await setup({
      session: null,
      kind: fileKind(async () => true),
      fileHandlers: [fileHandler],
      handlers: files(),
    });
    const command = createWorkbenchCommands(controller).find((c) => c.id === 'workspace.openWith');
    expect(command).toBeDefined();
    expect(command?.enabled?.(controller.services)).toBe(false);
    await controller.openFile('/a.md');
    expect(command?.enabled?.(controller.services)).toBe(true);
    const run = command?.run(controller.services);
    await vi.waitFor(() => expect(controller.getSnapshot().quickPick).not.toBeNull());
    const pick = controller.getSnapshot().quickPick;
    const items = await pick?.options.items('');
    expect(items?.map((item) => item.value)).toEqual([{ kindId: 'text' }]);
    pick?.resolve(null);
    await run;
  });

  it('opens a file again right after its tab closed, before the closed tab is torn down', async () => {
    const { controller, api } = await setup({
      session: null,
      kind: fileKind(async () => true),
      fileHandlers: [fileHandler],
      handlers: files(),
    });
    await controller.openFile('/a.md');
    const [first] = controller.listTabs();
    api.getPanel(first?.tabId ?? '')?.api.close();
    // The closed tab's teardown waits a tick, so its entry is still there.
    await controller.openFile('/a.md');
    expect(controller.listTabs().map((tab) => tab.title)).toEqual(['a.md']);
    expect(controller.listTabs()[0]?.tabId).not.toBe(first?.tabId);
  });

  it('opens a file chosen in the open dialog and records it', async () => {
    const { controller, invoked } = await setup({
      session: null,
      fileHandlers: [fileHandler],
      handlers: { ...files(), 'dialog:openFiles': () => ({ paths: ['/notes.md'] }) },
    });
    await controller.openFromDialog();
    expect(invoked('recent:opened').map((call) => call.request)).toEqual([{ path: '/notes.md' }]);
  });

  it('opens a recently opened file from the quick pick, or says it has gone', async () => {
    const recent = [{ id: 'r1', path: '/docs/a.md', name: 'a.md' }];
    let exists = true;
    const { controller, invoked } = await setup({
      session: null,
      fileHandlers: [fileHandler],
      handlers: {
        ...files(),
        'recent:list': () => recent,
        'recent:open': () => ({ path: exists ? '/docs/a.md' : null }),
      },
    });
    let done = controller.pickRecent();
    await vi.waitFor(() => expect(controller.getSnapshot().quickPick).not.toBeNull());
    let request = controller.getSnapshot().quickPick;
    const items = await request?.options.items('');
    expect(items?.map((item) => [item.label, item.detail])).toEqual([['a.md', '/docs/a.md']]);
    expect(await request?.options.items('zzz')).toEqual([]);
    request?.resolve(items?.[0]?.value ?? null);
    await done;
    expect(invoked('recent:open').map((call) => call.request)).toEqual([{ id: 'r1' }]);
    expect(controller.listTabs().map((tab) => tab.title)).toEqual(['a.md']);

    exists = false;
    done = controller.pickRecent();
    await vi.waitFor(() => expect(controller.getSnapshot().quickPick).not.toBeNull());
    request = controller.getSnapshot().quickPick;
    request?.resolve({ id: 'r1' });
    await done;
    expect(controller.getSnapshot().message).toBe('recentFileGone');
  });

  it('says so when nothing was opened recently', async () => {
    const { controller } = await setup({ session: null, handlers: { 'recent:list': () => [] } });
    await controller.pickRecent();
    expect(controller.getSnapshot().quickPick).toBeNull();
    expect(controller.getSnapshot().message).toBe('noRecentFiles');
  });

  it('Save all saves every changed tab, showing an untitled one first, and Cancel skips it', async () => {
    const saved: string[] = [];
    const activeWhenSaving: (string | undefined)[] = [];
    const kind = fileKind(async (bufferId) => {
      activeWhenSaving.push(controller.activeTab()?.tabId);
      // The untitled tab's Save as dialog is cancelled.
      if (bufferId.startsWith('untitled')) return false;
      saved.push(bufferId);
      return true;
    });
    const { controller, api } = await setup({
      session: null,
      kind,
      fileHandlers: [fileHandler],
      handlers: files(),
    });
    const ids = [
      controller.openTab('text', { bufferId: '/a.md' }),
      controller.openTab('text', { bufferId: 'untitled-1' }),
      controller.openTab('text', { bufferId: '/b.md' }),
    ];
    for (const id of ids) controller.attach(id, document.createElement('div'));
    api.getPanel(ids[0] ?? '')?.api.setActive();
    await controller.saveAll();
    expect(saved).toEqual(['/a.md', '/b.md']);
    expect(activeWhenSaving[1]).toBe(ids[1]);
  });

  it('Save all reports a tab that fails to save and saves the rest', async () => {
    const saved: string[] = [];
    const kind = fileKind(async (bufferId) => {
      if (bufferId === '/a.md') throw new Error('disk full');
      saved.push(bufferId);
      return true;
    });
    const { controller } = await setup({
      session: null,
      kind,
      fileHandlers: [fileHandler],
      handlers: files(),
    });
    const ids = [
      controller.openTab('text', { bufferId: '/a.md' }),
      controller.openTab('text', { bufferId: '/b.md' }),
    ];
    for (const id of ids) controller.attach(id, document.createElement('div'));
    await controller.saveAll();
    expect(saved).toEqual(['/b.md']);
    expect(controller.getSnapshot().message).toContain('disk full');
  });

  it('knows the file a tab shows, rendered or not', async () => {
    const { controller } = await setup({
      session: null,
      kind: fileKind(async () => true),
      fileHandlers: [fileHandler],
      handlers: files(),
    });
    const fileTab = controller.openTab('text', { bufferId: '/a.md' });
    const untitled = controller.openTab('text', { bufferId: 'untitled-1' });
    expect(controller.tabFilePath(fileTab)).toBe('/a.md');
    expect(controller.tabFilePath(untitled)).toBeNull();
    expect(controller.tabFilePath('missing')).toBeNull();
    controller.attach(fileTab, document.createElement('div'));
    expect(controller.tabFilePath(fileTab)).toBe('/a.md');
  });

  it('asks the visible sidebar view for its menu, else offers the edit menu', async () => {
    const { controller } = await setup({ session: null });
    const request = { target: null, x: 0, y: 0, source: 'mouse' as const, shiftKey: false };
    expect(controller.sidebarContextMenu(request)).toBe('edit');
  });
});

describe('WorkbenchController renaming tabs', () => {
  const renamedSession = (): WindowSession => ({
    ...session('b1'),
    tabs: [
      {
        id: 'tab-b1',
        kind: 'text',
        title: 'zsh',
        customTitle: 'Build server',
        state: { bufferId: 'b1' },
      },
    ],
  });

  /** A text kind that hands out each tab's setTitle. */
  const titledKind = (titles: Map<string, (title: string) => void>) => ({
    ...textKind(),
    render: (
      _host: HTMLElement,
      state: { bufferId: string },
      ctx: { tabId: string; setTitle(title: string): void },
    ) => {
      titles.set(ctx.tabId, ctx.setTitle);
      return { serialize: () => state, dispose: () => undefined };
    },
  });

  it('restores a custom name and goes back to the kind title when reset', async () => {
    const { controller } = await setup({ session: renamedSession() });
    expect(controller.getSnapshot().activeTabTitle).toBe('Build server');
    expect(controller.snapshot()?.tabs[0]).toMatchObject({
      title: 'zsh',
      customTitle: 'Build server',
    });

    controller.renameTab('tab-b1', null);
    expect(controller.getSnapshot().activeTabTitle).toBe('zsh');
    expect(controller.snapshot()?.tabs[0]).not.toHaveProperty('customTitle');
  });

  it('keeps the custom name while the kind changes its title', async () => {
    const titles = new Map<string, (title: string) => void>();
    const { controller } = await setup({ session: null, kind: titledKind(titles) });
    const id = controller.openTab('text');
    render(controller, id);
    controller.renameTab(id, '  Logs  ');
    titles.get(id)?.('tail -f app.log');
    expect(controller.getSnapshot().activeTabTitle).toBe('Logs');
    expect(controller.tabKindTitle(id)).toBe('tail -f app.log');

    controller.renameTab(id, ' \n ');
    expect(controller.getSnapshot().activeTabTitle).toBe('tail -f app.log');
  });

  it('saves the custom name when serialize fails', async () => {
    const { controller } = await setup({
      session: renamedSession(),
      kind: textKind({
        serialize: () => {
          throw new Error('broken');
        },
      }),
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(controller, 'tab-b1');
    expect(controller.snapshot()?.tabs[0]).toMatchObject({
      customTitle: 'Build server',
      state: { bufferId: 'b1' },
    });
  });

  it('keeps the custom name of a tab from another window, even with a clashing id', async () => {
    const { controller } = await setup({ session: session('b1') });
    controller.adopt({
      id: 'tab-b1',
      kind: 'text',
      title: 'zsh',
      customTitle: 'Moved',
      state: { bufferId: 'b2' },
    });
    expect(controller.listTabs().map((tab) => tab.title)).toEqual(['b1', 'Moved']);
  });

  it('keeps the custom name of a crash placeholder', async () => {
    const { controller } = await setup({ session: renamedSession(), crashed: true });
    expect(controller.listTabs()[0]?.title).toBe('Build server');
    const container = document.createElement('div');
    controller.attach('tab-b1', container);
    container.querySelector('button')?.click();
    expect(controller.snapshot()?.tabs[0]).toMatchObject({ customTitle: 'Build server' });
  });

  it('asks for the name in the quick pick', async () => {
    const { controller } = await setup({ session: renamedSession() });
    const done = controller.promptRenameTab('tab-b1');
    const request = controller.getSnapshot().quickPick;
    expect(request?.options.initialQuery).toBe('Build server');
    const items = await request?.options.items('Prod db');
    expect(items?.map((item) => item.label)).toEqual([
      'renameTo {"name":"Prod db"}',
      'renameReset',
    ]);
    expect(await request?.options.items('   ')).toHaveLength(1);
    request?.resolve(items?.[0]?.value ?? null);
    await done;
    expect(controller.getSnapshot().activeTabTitle).toBe('Prod db');
  });
});

describe('WorkbenchController duplicating tabs', () => {
  /** A text kind whose tabs duplicate into a buffer named after their own. */
  const copyKind = (): TabKind<{ bufferId: string }> => ({
    ...textKind(),
    create: (init) => ({ bufferId: init?.bufferId ?? 'new' }),
    render: (_host, state) => ({
      serialize: () => state,
      dispose: () => undefined,
      duplicate: () => Promise.resolve({ bufferId: `${state.bufferId}-copy` }),
    }),
  });

  it('opens the copy right after the original in its group', async () => {
    const { controller, api } = await setup({
      session: session('b1', 'b2', 'b3'),
      kind: copyKind(),
    });
    render(controller, 'tab-b1', 'tab-b2', 'tab-b3');
    expect(controller.canDuplicate('tab-b2')).toBe(true);
    const id = await controller.duplicateTab('tab-b2');
    expect(id).toBeTruthy();
    expect(api.addCalls.at(-1)).toMatchObject({
      id,
      position: { referenceGroup: { id: 'group-1' }, direction: 'within', index: 2 },
    });
    render(controller, id!);
    expect(
      controller
        .listTabs()
        .find((tab) => tab.tabId === id)
        ?.instance?.serialize(),
    ).toEqual({
      bufferId: 'b2-copy',
    });
  });

  it('keeps the name the user gave the original', async () => {
    const { controller, api } = await setup({ session: session('b1', 'b2'), kind: copyKind() });
    render(controller, 'tab-b1', 'tab-b2');
    controller.renameTab('tab-b1', 'Build server');
    const id = await controller.duplicateTab('tab-b1');
    expect(api.addCalls.at(-1)).toMatchObject({ id, title: 'Build server' });
    expect(controller.snapshot()?.tabs.find((tab) => tab.id === id)).toMatchObject({
      customTitle: 'Build server',
    });

    const plain = await controller.duplicateTab('tab-b2');
    expect(controller.snapshot()?.tabs.find((tab) => tab.id === plain)).not.toHaveProperty(
      'customTitle',
    );
  });

  it('does nothing for kinds without duplicate', async () => {
    const { controller, api } = await setup({ session: session('b1') });
    render(controller, 'tab-b1');
    const added = api.addCalls.length;
    expect(controller.canDuplicate('tab-b1')).toBe(false);
    await expect(controller.duplicateTab('tab-b1')).resolves.toBeNull();
    expect(api.addCalls).toHaveLength(added);
  });

  it('offers the Duplicate tab command only for tabs that can be duplicated', async () => {
    const { controller, api } = await setup({ session: session('b1'), kind: copyKind() });
    const command = createWorkbenchCommands(controller).find(
      (entry) => entry.id === 'workspace.duplicateTab',
    )!;
    expect(controller.isEnabled(command)).toBe(false);
    render(controller, 'tab-b1');
    api.getPanel('tab-b1')?.api.setActive();
    expect(controller.isEnabled(command)).toBe(true);
    await command.run(controller.services);
    expect(api.panels.map((panel) => panel.id)).toHaveLength(2);
  });
});

describe('WorkbenchController deferred visibility focus', () => {
  it('focuses synchronously when visible, defers while hidden, cancels stale frames, and focuses split re-attach', async () => {
    const focused: string[] = [];
    let visibilityByHost = 'visible';
    const focusableKind = (): TabKind<{ bufferId: string }> => ({
      ...textKind(),
      create: (init) => ({ bufferId: init?.bufferId ?? 'x' }),
      render: (_host, state) => ({
        serialize: () => state,
        dispose: () => undefined,
        focus: () => {
          focused.push(state.bufferId);
        },
      }),
    });
    const getComputedStyleSpy = vi
      .spyOn(window, 'getComputedStyle')
      .mockImplementation(() => ({ visibility: visibilityByHost }) as CSSStyleDeclaration);
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

    try {
      const { controller, api } = await setup({
        session: session('b1', 'b2'),
        kind: focusableKind(),
      });
      render(controller, 'tab-b1', 'tab-b2');
      focused.length = 0;

      // Synchronous focus when host is visible.
      api.getPanel('tab-b1')?.api.setActive();
      expect(focused).toEqual(['b1']);
      expect(frames).toHaveLength(0);

      // Re-attaching an already-rendered active tab into a split host re-focuses it.
      const splitContainer = document.createElement('div');
      document.body.append(splitContainer);
      controller.attach('tab-b1', splitContainer);
      expect(focused).toEqual(['b1', 'b1']);

      // When hidden during tab switch, defers via rAF until visible.
      focused.length = 0;
      visibilityByHost = 'hidden';
      api.getPanel('tab-b2')?.api.setActive();
      expect(focused).toEqual([]);
      expect(frames).toHaveLength(1);
      visibilityByHost = 'visible';
      frames.shift()!(16);
      expect(focused).toEqual(['b2']);

      // Switching away cancels the prior pending focus token; quickpick open blocks focus.
      focused.length = 0;
      visibilityByHost = 'hidden';
      api.getPanel('tab-b1')?.api.setActive();
      const staleFrame = frames.shift()!;
      api.getPanel('tab-b2')?.api.setActive();
      staleFrame(16);
      expect(focused).toEqual([]);
      visibilityByHost = 'visible';
      const menu = document.createElement('div');
      menu.className = 'kd-quickpick';
      document.body.append(menu);
      frames.shift()!(32);
      expect(focused).toEqual([]);
      menu.remove();

      controller.focusActiveTab('tab-b2');
      expect(focused).toEqual(['b2']);
      expect(cafSpy).toBeDefined();
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
      getComputedStyleSpy.mockRestore();
      document.body.replaceChildren();
    }
  });
});

describe('WorkbenchController preview tabs', () => {
  const handler: FileHandler = {
    kindId: 'text',
    priority: 1,
    extensions: '*',
    createInit: (path) => ({ bufferId: path }),
    pathOf: (state) => (state as { bufferId: string }).bufferId,
  };

  async function open(
    options: {
      session?: WindowSession | null;
      dirtyBuffers?: string[];
      instance?: Partial<TabInstance<{ bufferId: string }>>;
      stat?: Handler;
      enabled?: boolean;
    } = {},
  ) {
    const contexts = new Map<string, TabContext>();
    const dispose = vi.fn();
    const kind: TabKind<{ bufferId: string }> = {
      ...textKind(),
      create: (init) => ({ bufferId: init?.bufferId ?? 'new' }),
      render: (_host, state, context) => {
        contexts.set(state.bufferId, context);
        return { serialize: () => state, dispose, ...options.instance };
      },
    };
    const result = await setup({
      session: options.session ?? null,
      dirtyBuffers: options.dirtyBuffers,
      kind,
      fileHandlers: [handler],
      handlers: {
        'settings:getAll': () => ({ 'workspace.tabs.preview': options.enabled ?? true }),
        'file:stat': options.stat ?? (() => ({ isFile: true, size: 10 })),
      },
    });
    const { controller, api } = result;
    const preview = async (path: string) => {
      await controller.openFile(path, { preview: true });
      const id = api.panels.find((panel) => titleOf(panel.id) === path.slice(1))?.id;
      if (id) render(controller, id);
      return id as string;
    };
    const titleOf = (id: string) => controller.listTabs().find((tab) => tab.tabId === id)?.title;
    /** Titles in strip order, with a * after a preview tab. */
    const strip = () =>
      api.panels.map((p) => `${titleOf(p.id)}${controller.isPreviewTab(p.id) ? '*' : ''}`);
    return { ...result, contexts, dispose, preview, strip };
  }

  it('reuses one tab, in the same place, and ends the old one once', async () => {
    const { controller, preview, strip, dispose, api } = await open();
    await preview('/a');
    await controller.openFile('/z');
    api.getPanel(controller.listTabs()[0]?.tabId ?? '')?.api.setActive();
    await preview('/b');
    expect(strip()).toEqual(['b*', 'z']);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    expect(api.panels[0]?.params).toMatchObject({ preview: true });
  });

  it('never leaves the group without a tab while it replaces the only one', async () => {
    const { preview, api, strip } = await open();
    const first = await preview('/a');
    const counts: number[] = [];
    api.onDidRemovePanel(() => counts.push(api.panels.length));
    await preview('/b');
    expect(counts).toEqual([1]);
    expect(api.getPanel(first)).toBeUndefined();
    expect(strip()).toEqual(['b*']);
  });

  it('keeps a tab that is edited, renamed, kept open, or opened again for good', async () => {
    const { controller, preview, strip, contexts } = await open();
    await preview('/a');
    contexts.get('/a')?.setDirty(true);
    const b = await preview('/b');
    controller.renameTab(b, 'b');
    controller.keepTabOpen(await preview('/c'));
    await preview('/d');
    await controller.openFile('/d');
    await preview('/e');
    expect(strip()).toEqual(['a', 'b', 'c', 'd', 'e*']);
  });

  it('only focuses a file that is already open', async () => {
    const { controller, preview, strip } = await open();
    await controller.openFile('/a');
    await preview('/b');
    await preview('/a');
    expect(strip()).toEqual(['a', 'b*']);
  });

  describe('peek', () => {
    const peek = { preview: true, peek: true };

    it('shows a file without focusing it, until the file is opened', async () => {
      const focus = vi.fn();
      const { controller, api, strip } = await open({ instance: { focus } });
      for (const path of ['/a', '/b']) {
        await controller.openFile(path, peek);
        render(controller, api.activePanel?.id ?? '');
      }
      expect(strip()).toEqual(['b*']);
      expect(focus).not.toHaveBeenCalled();
      await controller.openFile('/b', { preview: true });
      expect(focus).toHaveBeenCalled();
      expect(strip()).toEqual(['b*']);
    });

    it('shows a file that is already open without focusing it', async () => {
      const focus = vi.fn();
      const { controller, api, preview, strip } = await open({ instance: { focus } });
      await controller.openFile('/a');
      const a = api.activePanel?.id ?? '';
      render(controller, a);
      await preview('/b');
      focus.mockClear();
      await controller.openFile('/a', peek);
      expect(api.activePanel?.id).toBe(a);
      expect(strip()).toEqual(['a', 'b*']);
      expect(focus).not.toHaveBeenCalled();
      controller.focusActiveTab(a);
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it('opens nothing when the setting is off or the preview tab cannot be replaced', async () => {
      const off = await open({ enabled: false });
      await off.controller.openFile('/a', peek);
      expect(off.strip()).toEqual([]);

      const running = await open({ instance: { closeRisks: () => [] } });
      await running.preview('/a');
      await running.controller.openFile('/b', peek);
      expect(running.strip()).toEqual(['a*']);
    });

    it('leaves a file that another group shows alone', async () => {
      const { controller, api, preview } = await open();
      await controller.openFile('/a');
      const b = await preview('/b');
      api.activeGroup = { id: 'group-2', panels: [] };
      await controller.openFile('/a', peek);
      expect(api.activePanel?.id).toBe(b);
    });

    it('is dropped when the user opens another file or picks a tab first', async () => {
      const waiting = new Map<string, () => void>();
      const stat = (request: unknown) =>
        new Promise((resolve) =>
          waiting.set((request as { path: string }).path, () =>
            resolve({ isFile: true, size: 10 }),
          ),
        );
      const { controller, api, strip } = await open({ stat });
      const peeked = controller.openFile('/a', peek);
      const opened = controller.openFile('/b');
      await vi.waitFor(() => expect(waiting.size).toBe(2));
      waiting.get('/b')?.();
      await opened;
      waiting.get('/a')?.();
      await peeked;
      expect(strip()).toEqual(['b']);

      const late = controller.openFile('/c', peek);
      await vi.waitFor(() => expect(waiting.has('/c')).toBe(true));
      controller.focusActiveTab(api.activePanel?.id ?? '');
      waiting.get('/c')?.();
      await late;
      expect(strip()).toEqual(['b']);
    });
  });

  it('does not replace a tab with unsaved changes or something still running', async () => {
    for (const instance of [{ isDirty: () => true }, { closeRisks: () => [] }]) {
      const { preview, strip } = await open({ instance });
      await preview('/a');
      await preview('/b');
      expect(strip()).toEqual(['a', 'b*']);
    }
  });

  it('opens only the last of several quick clicks, and one lasting tab for a double-click', async () => {
    const waiting: Array<() => void> = [];
    const stat = () =>
      new Promise((resolve) => waiting.push(() => resolve({ isFile: true, size: 10 })));
    const answerLastFirst = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      for (const answer of waiting.splice(0).reverse()) answer();
    };
    const { controller, strip } = await open({ stat });
    const clicks = ['/a', '/b', '/c'].map((path) => controller.openFile(path, { preview: true }));
    await answerLastFirst();
    await Promise.all(clicks);
    expect(strip()).toEqual(['c*']);

    const double = [
      controller.openFile('/d', { preview: true }),
      controller.openFile('/d', { preview: true }),
      controller.openFile('/d', { preview: false }),
    ];
    await answerLastFirst();
    await Promise.all(double);
    expect(strip()).toEqual(['c*', 'd']);
  });

  it('keeps a tab that is dragged elsewhere, but not one whose group moved', async () => {
    const { controller, preview, api, strip } = await open();
    await controller.openFile('/z');
    const a = await preview('/a');
    const panel = api.getPanel(a);
    if (!panel) throw new Error('Expected a panel');
    api.layoutChanged();
    api.moved(panel);
    expect(strip()).toEqual(['z', 'a*']);
    api.panels.reverse();
    api.moved(panel);
    expect(strip()).toEqual(['a', 'z']);
    const b = api.getPanel(await preview('/b'));
    if (b) api.moved(b, { id: 'group-2' });
    expect(strip()).toEqual(['a', 'z', 'b']);

    const alone = await open();
    const only = alone.api.getPanel(await alone.preview('/a'));
    if (only) alone.api.moved(only);
    expect(alone.strip()).toEqual(['a']);
  });

  it('saves and restores the preview tab, except one with unsaved changes', async () => {
    const first = await open();
    await first.preview('/a');
    expect(first.controller.snapshot()?.tabs[0]).toMatchObject({ preview: true });

    const saved = session('/a');
    saved.tabs = saved.tabs.map((tab) => ({ ...tab, preview: true }));
    const clean = await open({ session: saved });
    await clean.preview('/b');
    expect(clean.strip()).toEqual(['b*']);

    const dirty = await open({ session: saved, dirtyBuffers: ['/a'] });
    await dirty.preview('/b');
    expect(dirty.strip()).toEqual(['/a', 'b*']);

    const off = await open({ session: saved, enabled: false });
    expect(off.strip()).toEqual(['/a']);
  });

  it('keeps a tab sent to another window', async () => {
    const { controller, preview, invoked } = await open();
    await controller.move(await preview('/a'), 2);
    const request = invoked('tab:transfer')[0]?.request as { tab: Record<string, unknown> };
    expect(request.tab).not.toHaveProperty('preview');
  });

  it('opens each file in its own tab when the setting is off, and keeps the open one', async () => {
    const off = await open({ enabled: false });
    await off.preview('/a');
    await off.preview('/b');
    expect(off.strip()).toEqual(['a', 'b']);

    const on = await open();
    await on.preview('/a');
    on.emit('settings:changed', { key: 'workspace.tabs.preview', value: false });
    expect(on.strip()).toEqual(['a']);
  });

  it('offers Keep tab open only for a preview tab', async () => {
    const { controller, preview } = await open();
    const command = createWorkbenchCommands(controller).find(
      (entry) => entry.id === 'workspace.keepTabOpen',
    );
    if (!command) throw new Error('Expected the command');
    await preview('/a');
    expect(controller.isEnabled(command)).toBe(true);
    await command.run(controller.services);
    expect(controller.isEnabled(command)).toBe(false);
  });
});
