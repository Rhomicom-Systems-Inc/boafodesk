// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoafodeskApi, SidebarView } from '@boafodesk/contracts';
import { PopupMenu } from './PopupMenu';
import { ActivityBar } from './Sidebar';
import { ControllerContext, TabHeader } from './Workbench';
import { WorkbenchController } from './controller';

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
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button.kd-activity-button')];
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
