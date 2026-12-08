// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  sshProfileSchema,
  unavailableWorkbenchServices,
  type EventChannel,
  type InvokeChannel,
  type BoafodeskApi,
} from '@boafodesk/contracts';
import { SessionsView } from './sessions-view';

const profiles = [
  sshProfileSchema.parse({ id: 'a', name: 'Alpha', folder: 'work', host: 'a.example.com' }),
  sshProfileSchema.parse({ id: 'b', name: 'Beta', host: 'b.example.com' }),
];

const t = (key: string): string => key;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const opened: { kind: string; init: unknown }[] = [];
  const calls: { channel: string; request: unknown }[] = [];
  let changed: (() => void) | null = null;
  let answer = 0;
  const api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      calls.push({ channel, request });
      if (channel === 'ssh:profiles:list') return Promise.resolve(profiles);
      if (channel === 'dialog:message') return Promise.resolve({ response: answer });
      return Promise.resolve(undefined);
    },
    on: (channel: EventChannel, listener: () => void) => {
      if (channel === 'ssh:profilesChanged') changed = listener;
      return () => undefined;
    },
  } as unknown as BoafodeskApi;
  const services = unavailableWorkbenchServices({
    openTab: (kind, init) => {
      opened.push({ kind, init });
      return 'tab';
    },
    translate: (key) => key,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const view = new SessionsView(host, services, t, api);
  return {
    host,
    view,
    opened,
    calls,
    fireChanged: () => changed?.(),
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
});
