// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DockviewApi } from 'dockview-react';
import type { BoafodeskApi, TabInstance, TabKind, WindowSession } from '@boafodesk/contracts';
import { WorkbenchController } from './controller';

interface FakePanel {
  id: string;
  closed: boolean;
  api: {
    setActive(): void;
    close(): void;
    setTitle(): void;
    updateParameters(): void;
  };
}

/** Just enough of DockviewApi for the controller's tab and session code. */
function fakeApi() {
  const panels: FakePanel[] = [];
  let active: FakePanel | null = null;
  const api = {
    panels,
    get activePanel() {
      return active;
    },
    activeGroup: null,
    groups: [{ id: 'group-1' }],
    addCalls: [] as unknown[],
    addPanel(options: { id: string }) {
      api.addCalls.push(options);
      const { id } = options;
      const panel: FakePanel = {
        id,
        closed: false,
        api: {
          setActive: () => (active = panel),
          close: () => {
            panel.closed = true;
            panels.splice(panels.indexOf(panel), 1);
          },
          setTitle: () => undefined,
          updateParameters: () => undefined,
        },
      };
      panels.push(panel);
      active = panel;
      return panel;
    },
    getPanel: (id: string) => panels.find((p) => p.id === id),
    removePanel: (panel: FakePanel) => panels.splice(panels.indexOf(panel), 1),
    onDidRemovePanel: () => ({ dispose: () => undefined }),
    onDidActivePanelChange: () => ({ dispose: () => undefined }),
    onDidLayoutChange: () => ({ dispose: () => undefined }),
    toJSON: () => ({}),
    fromJSON: () => undefined,
    clear: () => undefined,
  };
  return api;
}

type Handler = (request: unknown) => unknown;

function fakeIpc(handlers: Record<string, Handler>) {
  const calls: { channel: string; request: unknown }[] = [];
  const ipc = {
    windowId: 1,
    platform: 'darwin',
    grantDroppedFiles: async () => [],
    on: () => () => undefined,
    invoke: async (channel: string, request?: unknown) => {
      calls.push({ channel, request });
      const handler = handlers[channel];
      return handler ? handler(request) : undefined;
    },
  };
  return { ipc: ipc as unknown as BoafodeskApi, calls };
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
}) {
  const dirty = new Set(options.dirtyBuffers ?? []);
  const { ipc, calls } = fakeIpc({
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
  });
  const kind = options.kind ?? textKind();
  const controller = new WorkbenchController(
    {
      kinds: new Map([[kind.id, kind as TabKind<unknown>]]),
      commands: new Map(),
      fileHandlers: [],
      sidebarViews: new Map(),
      settings: new Map(),
      translate: (_namespace, key) => key,
    },
    ipc,
  );
  const api = fakeApi();
  controller.connect();
  controller.setApi(api as unknown as DockviewApi);
  await vi.waitFor(() => expect(calls.some((c) => c.channel === 'window:ready')).toBe(true));
  const invoked = (channel: string) => calls.filter((c) => c.channel === channel);
  return { controller, api, invoked };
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
    expect(controller.getSnapshot().message).toBe('cannotSaveAll');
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
});
