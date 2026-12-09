// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ActiveTab,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type BoafodeskApi,
  type RemoteEntry,
  type RemoteTabInfo,
} from '@boafodesk/contracts';
import { SftpView } from './sftp-view';

const entry = (name: string, type: RemoteEntry['type'], size = 10): RemoteEntry => ({
  name,
  type,
  size,
  mtimeMs: 0,
  mode: 0o644,
});

class Fixture {
  readonly calls: { channel: string; request: unknown }[] = [];
  readonly listeners = new Map<string, Set<(payload: never) => void>>();
  readonly tabListeners = new Set<(tab: ActiveTab | null) => void>();
  readonly sent: string[] = [];
  readonly cwdListeners = new Set<(cwd: string) => void>();
  cwd: string | null = null;
  listings = new Map<string, RemoteEntry[]>([
    ['/home/me', [entry('b.txt', 'file'), entry('docs', 'directory')]],
    ['/home/me/docs', [entry('x.md', 'file')]],
    ['/srv', []],
  ]);
  dialogAnswer = 0;
  active: ActiveTab | null = null;

  readonly remote: RemoteTabInfo = {
    connectionId: 'c1',
    cwd: () => this.cwd,
    onCwdChange: (listener) => {
      this.cwdListeners.add(listener);
      return () => this.cwdListeners.delete(listener);
    },
    sendText: (text) => this.sent.push(text),
  };

  readonly api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      this.calls.push({ channel, request });
      switch (channel) {
        case 'sftp:realpath':
          return Promise.resolve({ path: '/home/me' });
        case 'sftp:list': {
          const path = (request as { path: string }).path;
          const entries = this.listings.get(path);
          return entries
            ? Promise.resolve({ path, entries })
            : Promise.reject(new Error(`No such folder ${path}`));
        }
        case 'dialog:message':
          return Promise.resolve({ response: this.dialogAnswer });
        case 'dialog:openFiles':
          return Promise.resolve({ paths: ['/local/a.txt'] });
        default:
          return Promise.resolve(undefined);
      }
    },
    on: (channel: EventChannel, listener: (payload: never) => void) => {
      const set = this.listeners.get(channel) ?? new Set();
      set.add(listener);
      this.listeners.set(channel, set);
      return () => set.delete(listener);
    },
    windowId: 1,
    platform: 'linux',
    grantDroppedFiles: () => Promise.resolve([]),
  } as unknown as BoafodeskApi;

  readonly services = unavailableWorkbenchServices({
    activeTab: () => this.active,
    onActiveTabChange: (listener) => {
      this.tabListeners.add(listener);
      return () => this.tabListeners.delete(listener);
    },
  });

  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const listener of [...(this.listeners.get(channel) ?? [])]) listener(payload as never);
  }

  setActive(remote: RemoteTabInfo | null): void {
    this.active = {
      tabId: 't',
      kindId: remote ? 'ssh' : 'markdown',
      title: 't',
      instance: {
        serialize: () => ({}),
        dispose: () => undefined,
        ...(remote ? { remote: () => remote } : {}),
      },
    };
    for (const listener of this.tabListeners) listener(this.active);
  }

  callsTo(channel: string) {
    return this.calls.filter((call) => call.channel === channel);
  }
}

const t = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key} ${JSON.stringify(values)}` : key;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function mount(fixture: Fixture): { host: HTMLElement; view: SftpView } {
  const host = document.createElement('div');
  document.body.append(host);
  return { host, view: new SftpView(host, fixture.services, t, fixture.api) };
}

const names = (host: HTMLElement): string[] =>
  [...host.querySelectorAll('[role=option] .kd-sftp-name')].map((node) => node.textContent ?? '');

afterEach(() => {
  document.body.replaceChildren();
});

describe('SftpView', () => {
  it('shows an empty state when the active tab is not an SSH tab', async () => {
    const fixture = new Fixture();
    fixture.setActive(null);
    const { host } = mount(fixture);
    await flush();
    expect(host.querySelector<HTMLElement>('.kd-sftp-empty')?.textContent).toBe('emptyNoSsh');
    expect(host.querySelector<HTMLElement>('.kd-sftp-main')?.hidden).toBe(true);
    expect(fixture.callsTo('sftp:list')).toHaveLength(0);
  });

  it('lists the login folder, folders first, and opens a folder', async () => {
    const fixture = new Fixture();
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    expect(fixture.callsTo('sftp:realpath')).toHaveLength(1);
    expect(names(host)).toEqual(['docs/', 'b.txt']);
    expect(host.querySelector<HTMLInputElement>('input[type=text]')?.value).toBe('/home/me');

    const first = host.querySelector<HTMLElement>('[role=option]');
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(names(host)).toEqual(['x.md']);

    host
      .querySelector<HTMLElement>('[role=listbox]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    await flush();
    expect(names(host)).toEqual(['docs/', 'b.txt']);
  });

  it('follows the terminal folder and offers to turn tracking on', async () => {
    const fixture = new Fixture();
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    const notice = host.querySelector<HTMLElement>('.kd-sftp-notice');
    expect(notice?.hidden).toBe(false);

    const enable = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'enableTracking',
    );
    enable?.click();
    expect(fixture.sent).toHaveLength(1);
    expect(fixture.sent[0]).toContain('__kd_osc7');

    fixture.cwd = '/srv';
    for (const listener of fixture.cwdListeners) listener('/srv');
    await flush();
    expect(notice?.hidden).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[type=text]')?.value).toBe('/srv');
  });

  it('starts in the folder the shell already reported', async () => {
    const fixture = new Fixture();
    fixture.cwd = '/home/me/docs';
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    expect(fixture.callsTo('sftp:realpath')).toHaveLength(0);
    expect(names(host)).toEqual(['x.md']);
  });

  it('shows a list error and keeps the old listing', async () => {
    const fixture = new Fixture();
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    const input = host.querySelector<HTMLInputElement>('input[type=text]');
    if (!input) throw new Error('path field missing');
    input.value = '/nope';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(host.querySelector('.kd-sftp-error')?.textContent).toContain('No such folder /nope');
    expect(names(host)).toEqual(['docs/', 'b.txt']);
  });

  it('deletes after confirmation only', async () => {
    const fixture = new Fixture();
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    const options = host.querySelectorAll<HTMLElement>('[role=option]');
    options[1]?.click();
    const remove = [...host.querySelectorAll('button')].find((b) => b.textContent === 'delete');

    fixture.dialogAnswer = 1;
    remove?.click();
    await flush();
    expect(fixture.callsTo('sftp:delete')).toHaveLength(0);

    fixture.dialogAnswer = 0;
    remove?.click();
    await flush();
    expect(fixture.callsTo('sftp:delete')[0]?.request).toEqual({
      connectionId: 'c1',
      path: '/home/me/b.txt',
    });
  });

  it('uploads chosen files into the current folder and shows progress', async () => {
    const fixture = new Fixture();
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'upload')?.click();
    await flush();
    expect(fixture.callsTo('sftp:upload')[0]?.request).toEqual({
      connectionId: 'c1',
      localPaths: ['/local/a.txt'],
      remoteDir: '/home/me',
    });

    fixture.emit('sftp:progress', {
      transferId: 'x1',
      connectionId: 'c1',
      direction: 'upload',
      file: '/home/me/a.txt',
      filesDone: 0,
      filesTotal: 1,
      bytesDone: 5,
      bytesTotal: 10,
      state: 'running',
    });
    const progressRow = host.querySelector('.kd-sftp-transfer');
    const cancelBtn = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'cancelTransfer',
    )!;
    cancelBtn.focus();
    fixture.emit('sftp:progress', {
      transferId: 'x1',
      connectionId: 'c1',
      direction: 'upload',
      file: '/home/me/a.txt',
      filesDone: 0,
      filesTotal: 1,
      bytesDone: 8,
      bytesTotal: 10,
      state: 'running',
    });
    expect(host.querySelector('.kd-sftp-transfer')).toBe(progressRow);
    expect(document.activeElement).toBe(cancelBtn);
    expect(host.querySelector('progress')?.value).toBe(8);
    cancelBtn.click();
    await flush();
    expect(fixture.callsTo('sftp:cancel')[0]?.request).toEqual({ transferId: 'x1' });
  });

  it('omits empty modified clause when mtimeMs is 0 and keeps empty listbox focusable', async () => {
    const fixture = new Fixture();
    fixture.listings.set('/empty', []);
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    const fileItem = host.querySelectorAll<HTMLElement>('[role=option]')[1]!;
    expect(fileItem.getAttribute('aria-label')).toContain('itemLabelFileNoDate');

    const input = host.querySelector<HTMLInputElement>('input[type=text]')!;
    input.value = '/empty';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const listbox = host.querySelector<HTMLElement>('[role=listbox]')!;
    expect(listbox.tabIndex).toBe(0);
    expect(listbox.children).toHaveLength(0);
    expect(host.querySelector<HTMLElement>('.kd-sftp-list-status')?.textContent).toBe(
      'folderEmpty',
    );
  });

  it('goes back to the empty state when the tab changes to a non-SSH tab', async () => {
    const fixture = new Fixture();
    fixture.setActive(fixture.remote);
    const { host } = mount(fixture);
    await flush();
    fixture.setActive(null);
    expect(host.querySelector<HTMLElement>('.kd-sftp-main')?.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>('.kd-sftp-empty')?.hidden).toBe(false);
  });
});
