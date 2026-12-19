// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoafodeskApi, Command, SidebarView, TabKind } from '@boafodesk/contracts';
import { PopupMenu } from './PopupMenu';
import { ActivityBar } from './Sidebar';
import { ControllerContext, TabHeader } from './Workbench';
import { WorkbenchController } from './controller';
import { buildNewMenuItems } from './new-menu';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

function fakeIpc(platform = 'darwin'): BoafodeskApi {
  return {
    windowId: 1,
    platform,
    grantDroppedFiles: async () => [],
    on: () => () => undefined,
    invoke: async () => undefined,
  } as unknown as BoafodeskApi;
}

function sidebarView(id: string, titleKey: string, order: number): SidebarView {
  return {
    id,
    titleKey,
    order,
    render: () => ({ dispose: () => undefined }),
  };
}

let mountedRoot: Root | null = null;
let mountedHost: HTMLDivElement | null = null;

function mount(element: React.ReactElement): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  mountedHost = host;
  mountedRoot = createRoot(host);
  act(() => {
    mountedRoot?.render(element);
  });
  return host;
}

afterEach(() => {
  act(() => {
    mountedRoot?.unmount();
  });
  mountedRoot = null;
  mountedHost?.remove();
  mountedHost = null;
  document.body.replaceChildren();
});

describe('ActivityBar icons', () => {
  it('renders labeled icon buttons without rotated vertical text', () => {
    const sidebarViews = new Map<string, SidebarView>([
      ['files.tree', sidebarView('files.tree', 'files:files', 10)],
      ['search.findInFiles', sidebarView('search.findInFiles', 'search:find', 20)],
      ['ssh.sessions', sidebarView('ssh.sessions', 'ssh:sessions', 30)],
      ['transfer.sftp', sidebarView('transfer.sftp', 'transfer:sftp', 40)],
    ]);
    const controller = new WorkbenchController(
      {
        kinds: new Map(),
        commands: new Map(),
        fileHandlers: [],
        sidebarViews,
        settings: new Map(),
        translate: (ns, key) => `${ns}:${key}`,
      },
      fakeIpc(),
    );

    const host = mount(<ActivityBar controller={controller} state={controller.getSnapshot()} />);
    const buttons = [
      ...host.querySelectorAll<HTMLButtonElement>(
        '.kd-activitybar-views button.kd-activity-button',
      ),
    ];
    expect(buttons).toHaveLength(5);
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'files:files',
      'search:find',
      'ssh:sessions',
      'transfer:sftp',
      'workspace:outline',
    ]);
    expect(host.querySelector('.kd-activity-label')).toBeNull();
    for (const button of buttons) {
      expect(button.querySelector('svg')).not.toBeNull();
    }
    // No commands or openable kinds are registered, so no empty toolbar is rendered.
    expect(host.querySelector('.kd-activitybar-actions')).toBeNull();
  });

  it('renders bottom vertical utility rail with roving tabindex and toggles the New menu', () => {
    const run = vi.fn();
    const commands = new Map<string, Command>([
      [
        'workspace.newMarkdown',
        {
          id: 'workspace.newMarkdown',
          titleKey: 'workspace:command.newMarkdown',
          keybinding: 'CmdOrCtrl+N',
          run,
        },
      ],
      [
        'workspace.openFile',
        {
          id: 'workspace.openFile',
          titleKey: 'workspace:command.openFile',
          keybinding: 'CmdOrCtrl+O',
          run,
        },
      ],
      [
        'workspace.connectTo',
        { id: 'workspace.connectTo', titleKey: 'workspace:command.connectTo', run },
      ],
      [
        'settings.open',
        { id: 'settings.open', titleKey: 'settings:open', keybinding: 'CmdOrCtrl+,', run },
      ],
    ]);
    const controller = new WorkbenchController(
      {
        kinds: new Map(),
        commands,
        fileHandlers: [],
        sidebarViews: new Map(),
        settings: new Map(),
        translate: (ns, key) => `${ns}:${key}`,
      },
      fakeIpc(),
    );

    const host = mount(<ActivityBar controller={controller} state={controller.getSnapshot()} />);
    const toolbar = host.querySelector<HTMLElement>('[role="toolbar"]')!;
    expect(toolbar.getAttribute('aria-orientation')).toBe('vertical');
    expect(toolbar.getAttribute('aria-label')).toBe('workspace:toolbar');

    const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'workspace:newMenu',
      'workspace:command.openFile',
      'workspace:command.connectTo',
      'settings:open',
    ]);
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);

    // Roving keyboard navigation: ArrowDown, End, Home, ArrowUp.
    act(() => {
      buttons[0]?.focus();
      toolbar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons.map((b) => b.tabIndex)).toEqual([-1, 0, -1, -1]);

    act(() => {
      toolbar.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[3]);

    act(() => {
      toolbar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[0]);

    act(() => {
      toolbar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[3]);

    // Clicking New opens the menu; pointerdown on the anchor itself does not close-and-reopen it.
    act(() => {
      buttons[0]?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      buttons[0]?.click();
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
    act(() => {
      buttons[0]?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      buttons[0]?.click();
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });
});

describe('PopupMenu placement and resize', () => {
  it('clamps right-end placement inside a 640x480 viewport and closes on resize', () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { value: 480, configurable: true });
    try {
      const anchor = document.createElement('button');
      anchor.getBoundingClientRect = () =>
        ({ top: 305, bottom: 337, left: 5, right: 37, width: 32, height: 32 }) as DOMRect;
      document.body.append(anchor);
      const onDone = vi.fn();
      mount(
        <PopupMenu
          anchor={anchor}
          label="New tab"
          placement="right-end"
          items={[{ key: 'a', label: 'A', run: vi.fn() }]}
          onDone={onDone}
        />,
      );
      const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
      expect(menu.style.left).toBe('41px');
      expect(Number.parseFloat(menu.style.bottom)).toBe(72);
      expect(Number.parseFloat(menu.style.maxHeight)).toBe(400);

      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(onDone).toHaveBeenCalledWith(false);
    } finally {
      Object.defineProperty(window, 'innerHeight', { value: originalHeight, configurable: true });
    }
  });
});

describe('buildNewMenuItems', () => {
  it('groups commands with separators, formats shortcuts, and appends unknown tab kinds', () => {
    const run = vi.fn();
    const commands = new Map<string, Command>([
      [
        'workspace.newMarkdown',
        {
          id: 'workspace.newMarkdown',
          titleKey: 'workspace:command.newMarkdown',
          keybinding: 'CmdOrCtrl+N',
          run,
        },
      ],
      [
        'terminal.new',
        { id: 'terminal.new', titleKey: 'terminal:newTerminal', keybinding: 'Ctrl+Shift+`', run },
      ],
      ['speed.openDashboard', { id: 'speed.openDashboard', titleKey: 'speed:openDashboard', run }],
    ]);
    const customKind = {
      id: 'custom-plugin',
      titleKey: 'custom:title',
      render: () => ({ serialize: () => ({}), dispose: () => undefined }),
    } as unknown as TabKind<unknown>;
    const controller = new WorkbenchController(
      {
        kinds: new Map([['custom-plugin', customKind]]),
        commands,
        fileHandlers: [],
        sidebarViews: new Map(),
        settings: new Map(),
        translate: (ns, key, values) =>
          values?.['title'] ? `${ns}:${key}:${String(values['title'])}` : `${ns}:${key}`,
      },
      fakeIpc('darwin'),
    );
    const onBeforeRun = vi.fn();
    const items = buildNewMenuItems(controller, onBeforeRun);
    expect(items.map((item) => ('separator' in item ? '---' : item.key))).toEqual([
      'workspace.newMarkdown',
      '---',
      'terminal.new',
      '---',
      'speed.openDashboard',
      '---',
      'kind:custom-plugin',
    ]);
    const mdItem = items[0];
    if (!mdItem || 'separator' in mdItem) throw new Error('Expected markdown item');
    expect(mdItem.shortcut).toBe('⌘N');
    const termItem = items[2];
    if (!termItem || 'separator' in termItem) throw new Error('Expected terminal item');
    expect(termItem.shortcut).toBe('⌃⇧`');
    expect(onBeforeRun).not.toHaveBeenCalled();
    mdItem.run();
    expect(onBeforeRun).toHaveBeenCalledOnce();
  });
});

describe('PopupMenu shortcuts', () => {
  it('renders an optional right-aligned shortcut column marked aria-hidden', () => {
    const anchor = document.createElement('button');
    anchor.getBoundingClientRect = () =>
      ({ top: 10, bottom: 30, left: 10, right: 100, width: 90, height: 20 }) as DOMRect;
    document.body.append(anchor);

    const onRun = vi.fn();
    mount(
      <PopupMenu
        anchor={anchor}
        label="Tab menu"
        items={[
          { key: 'close', label: 'Close', shortcut: 'Del', run: onRun },
          { key: 'sep', separator: true },
          { key: 'all', label: 'Close all', run: vi.fn() },
        ]}
        onDone={vi.fn()}
      />,
    );

    const items = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items).toHaveLength(2);
    expect(items[0]?.querySelector('.kd-menu-label')?.textContent).toBe('Close');
    const shortcut = items[0]?.querySelector('.kd-menu-shortcut');
    expect(shortcut?.textContent).toBe('Del');
    expect(shortcut?.getAttribute('aria-hidden')).toBe('true');
    expect(items[1]?.querySelector('.kd-menu-shortcut')).toBeNull();
  });
});

describe('TabHeader click focus', () => {
  it('re-focuses an active tab when its header is clicked, without firing for action or close buttons', () => {
    const controller = new WorkbenchController(
      {
        kinds: new Map(),
        commands: new Map(),
        fileHandlers: [],
        sidebarViews: new Map(),
        settings: new Map(),
        translate: (ns, key) => `${ns}:${key}`,
      },
      fakeIpc(),
    );
    const focusActiveTab = vi
      .spyOn(controller, 'focusActiveTab')
      .mockImplementation(() => undefined);
    const requestClose = vi
      .spyOn(controller, 'requestClose')
      .mockImplementation(() => Promise.resolve());
    const api = {
      isActive: true,
      onDidTitleChange: () => ({ dispose: () => undefined }),
      title: 'Terminal',
    };
    const host = mount(
      <ControllerContext.Provider value={controller}>
        <TabHeader
          api={api as never}
          containerApi={{} as never}
          tabLocation={'header' as never}
          params={{ tabId: 'term-1', kindId: 'terminal' }}
        />
      </ControllerContext.Provider>,
    );

    const header = host.querySelector<HTMLElement>('.kd-tab')!;
    header.click();
    expect(focusActiveTab).toHaveBeenCalledTimes(1);
    expect(focusActiveTab).toHaveBeenCalledWith('term-1');

    host.querySelector<HTMLElement>('.kd-tab-actions-btn')!.click();
    host.querySelector<HTMLElement>('.kd-tab-close-btn')!.click();
    expect(focusActiveTab).toHaveBeenCalledTimes(1);
    expect(requestClose).toHaveBeenCalledWith('term-1');
  });
});
