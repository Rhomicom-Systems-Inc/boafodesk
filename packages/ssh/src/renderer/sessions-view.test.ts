// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  sshProfileSchema,
  unavailableWorkbenchServices,
  type ActiveTab,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type BoafodeskApi,
} from '@boafodesk/contracts';
import { copyName, SessionsView } from './sessions-view';

const profiles = [
  sshProfileSchema.parse({ id: 'a', name: 'Alpha', folder: 'work', host: 'a.example.com' }),
  sshProfileSchema.parse({ id: 'b', name: 'Beta', host: 'b.example.com' }),
];

const t = (key: string): string => key;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const opened: { kind: string; init: unknown }[] = [];
  const calls: { channel: string; request: unknown }[] = [];
  const listeners = new Map<string, Set<(payload: never) => void>>();
  let tabs: ActiveTab[] = [];
  let onActiveTab: ((tab: ActiveTab | null) => void) | null = null;
  let answer = 0;
  const commands: string[] = [];
  const api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      calls.push({ channel, request });
      if (channel === 'ssh:profiles:list') return Promise.resolve(profiles);
      if (channel === 'dialog:message') return Promise.resolve({ response: answer });
      return Promise.resolve(undefined);
    },
    on: (channel: EventChannel, listener: (payload: never) => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => set.delete(listener);
    },
  } as unknown as BoafodeskApi;
  const services = unavailableWorkbenchServices({
    openTab: (kind, init) => {
      opened.push({ kind, init });
      return 'tab';
    },
    listTabs: () => tabs,
    onActiveTabChange: (listener) => {
      onActiveTab = listener;
      return () => {
        onActiveTab = null;
      };
    },
    translate: (key) => key,
    runCommand: (id) => {
      commands.push(id);
      return Promise.resolve();
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const view = new SessionsView(host, services, t, api);
  return {
    host,
    view,
    opened,
    calls,
    commands,
    fireChanged: () => {
      for (const listener of listeners.get('ssh:profilesChanged') ?? []) {
        (listener as () => void)();
      }
    },
    emitStatus: (payload: EventPayload<'ssh:status'>) => {
      for (const listener of listeners.get('ssh:status') ?? []) {
        (listener as (p: EventPayload<'ssh:status'>) => void)(payload);
      }
    },
    setTabs: (next: ActiveTab[]) => {
      tabs = next;
      onActiveTab?.(next[0] ?? null);
    },
    setAnswer: (n: number) => (answer = n),
  };
}

const labels = (host: HTMLElement): string[] =>
  [...host.querySelectorAll('[role=treeitem] .kd-ssh-item-name')].map((n) => n.textContent ?? '');

afterEach(() => {
  document.body.replaceChildren();
});

describe('SessionsView', () => {
  it('shows folders and profiles as an ARIA tree', async () => {
    const { host } = setup();
    await flush();
    expect(host.querySelector('[role=tree]')).not.toBeNull();
    expect(labels(host)).toEqual(['work', 'Alpha', 'Beta']);
    const folder = host.querySelector('[role=treeitem]');
    expect(folder?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelectorAll('[role=treeitem][aria-level="2"]')).toHaveLength(1);
  });

  it('collapses a folder with ArrowLeft and connects with Enter', async () => {
    const { host, opened } = setup();
    await flush();
    const tree = host.querySelector<HTMLElement>('[role=tree]');
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(labels(host)).toEqual(['work', 'Beta']);

    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(opened).toEqual([{ kind: 'ssh', init: { target: { profileId: 'b' }, title: 'Beta' } }]);
  });

  it('reloads on ssh:profilesChanged', async () => {
    const { calls, fireChanged } = setup();
    await flush();
    fireChanged();
    await flush();
    expect(calls.filter((call) => call.channel === 'ssh:profiles:list')).toHaveLength(2);
  });

  it('deletes only after the dialog is confirmed', async () => {
    const { host, calls, setAnswer } = setup();
    await flush();
    const tree = host.querySelector<HTMLElement>('[role=tree]');
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    setAnswer(1);
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await flush();
    expect(calls.some((call) => call.channel === 'ssh:profiles:delete')).toBe(false);
    setAnswer(0);
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await flush();
    expect(calls.find((call) => call.channel === 'ssh:profiles:delete')?.request).toEqual({
      id: 'a',
    });
  });

  it('uses SVG chevron twisties, toggles folders on single-click and Space, and preserves profile double-click', async () => {
    const { host, opened } = setup();
    await flush();
    const folder = host.querySelector<HTMLElement>('[role=treeitem][data-key="f:work"]');
    expect(folder?.querySelector('.kd-ssh-twisty svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(folder?.querySelector('.kd-ssh-twisty')?.textContent).toBe('');

    folder?.click();
    expect(labels(host)).toEqual(['work', 'Beta']);
    expect(
      host.querySelector('[role=treeitem][data-key="f:work"]')?.getAttribute('aria-expanded'),
    ).toBe('false');

    const tree = host.querySelector<HTMLElement>('[role=tree]');
    tree?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(labels(host)).toEqual(['work', 'Alpha', 'Beta']);

    const beta = host.querySelector<HTMLElement>('[role=treeitem][data-key="p:b"]');
    beta?.click();
    expect(opened).toHaveLength(0);
    expect(beta?.getAttribute('aria-selected')).toBe('true');
    beta?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(opened).toEqual([{ kind: 'ssh', init: { target: { profileId: 'b' }, title: 'Beta' } }]);
  });

  it('tracks connected/idle status dots without changing accessible names', async () => {
    const { host, setTabs, emitStatus } = setup();
    await flush();
    const dotA = () =>
      host.querySelector<HTMLElement>('.kd-status-dot[data-profile-id="a"]')?.dataset['state'];
    const dotB = () =>
      host.querySelector<HTMLElement>('.kd-status-dot[data-profile-id="b"]')?.dataset['state'];
    expect(dotA()).toBe('idle');
    expect(dotB()).toBe('idle');
    expect(
      host.querySelector('[role=treeitem][data-key="p:a"]')?.getAttribute('aria-label'),
    ).toContain('Alpha');

    let ready = true;
    setTabs([
      {
        tabId: 't1',
        kindId: 'ssh',
        title: 'Alpha',
        instance: {
          serialize: () => ({ target: { profileId: 'a' }, connectionId: 'c1' }),
          dispose: () => undefined,
          remote: () =>
            ready
              ? {
                  connectionId: 'c1',
                  cwd: () => null,
                  onCwdChange: () => () => undefined,
                  sendText: () => undefined,
                }
              : null,
        },
      },
    ]);
    expect(dotA()).toBe('connected');
    expect(dotB()).toBe('idle');

    ready = false;
    emitStatus({ connectionId: 'c1', state: 'closed' });
    expect(dotA()).toBe('idle');
  });

  it('runs the import from other apps', async () => {
    const { host, commands } = setup();
    await flush();
    [...host.querySelectorAll<HTMLButtonElement>('[role=toolbar] button')]
      .find((b) => b.textContent === 'importOtherApps')
      ?.click();
    expect(commands).toEqual(['vault.importSessions']);
  });

  it('supports ArrowLeft/ArrowRight/Home/End on the toolbar and preserves tree focus on render', async () => {
    const { host, fireChanged } = setup();
    await flush();
    const tree = host.querySelector<HTMLElement>('[role=tree]');
    const beta = host.querySelector<HTMLElement>('[role=treeitem][data-key="p:b"]');
    beta?.click();
    beta?.focus();
    expect(document.activeElement).toBe(beta);

    fireChanged();
    await flush();
    const newBeta = host.querySelector<HTMLElement>('[role=treeitem][data-key="p:b"]');
    expect(document.activeElement).toBe(newBeta);
    expect(tree?.contains(document.activeElement)).toBe(true);

    const toolbar = host.querySelector<HTMLElement>('[role=toolbar]');
    const buttons = [...(toolbar?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    expect(buttons).toHaveLength(6);
    buttons[0]?.focus();
    toolbar?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(buttons[1]);
    toolbar?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(buttons[5]);
    toolbar?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(buttons[0]);
    toolbar?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(buttons[5]);
  });
});

describe('copyName', () => {
  const t = (key: string, values?: Record<string, string | number>): string =>
    key === 'copyName' ? `${values?.name} (copy)` : `${values?.name} (copy ${values?.count})`;

  it('numbers copies so every name stays unique', () => {
    expect(copyName('web', ['web'], t)).toBe('web (copy)');
    expect(copyName('web', ['web', 'web (copy)'], t)).toBe('web (copy 2)');
    expect(copyName('web', ['web', 'web (copy)', 'web (copy 2)'], t)).toBe('web (copy 3)');
  });
});
