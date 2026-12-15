// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ConnectSshWithoutShell,
  type TabContext,
  type TabInstance,
  type TransferJob,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import { newTransferTabCommand } from './commands';
import { watchRemoteEdits } from './edit-status';
import { entry, FakeApi, flush, translate } from './fake-api';
import type { TransferTabState } from './tab-state';
import { createTransferTabKind } from './transfer-tab';

interface Fixture {
  api: FakeApi;
  host: HTMLElement;
  titles: string[];
  stateChanges: number;
  opened: string[];
  sshCalls: Parameters<ConnectSshWithoutShell>[0][];
  render(state: TransferTabState): TabInstance<TransferTabState>;
}

function setup(options: { projects?: string[]; ssh?: ConnectSshWithoutShell } = {}): Fixture {
  const api = new FakeApi();
  api.handle('transfer:sites:list', () => [
    {
      id: 's1',
      name: 'Work',
      folder: '',
      host: 'ftp.example.com',
      security: 'none',
      hasPassword: false,
      remoteDir: '/www',
    },
  ]);
  api.handle('ssh:profiles:list', () => []);
  api.handle('transfer:queue:list', () => []);
  api.handle('transfer:fs:realpath', () => ({ path: '/home/alice' }));
  api.handle('transfer:fs:list', ({ path }) => {
    if (path === '/gone') throw new Error('No such folder');
    return { path, entries: [entry('notes.txt')] };
  });
  api.handle('transfer:local:list', ({ path }) => {
    if (path === '/not-granted') throw new Error('Access was not granted');
    return { path, entries: [entry('report.pdf')] };
  });
  const host = document.createElement('div');
  document.body.append(host);
  const fixture: Fixture = {
    api,
    host,
    titles: [],
    stateChanges: 0,
    opened: [],
    sshCalls: [],
    render(state) {
      const services: WorkbenchServices = unavailableWorkbenchServices({
        projects: {
          list: () => options.projects ?? [],
          add: async () => null,
          remove: async () => undefined,
          onChange: () => () => undefined,
        },
        openFile: async (path) => {
          fixture.opened.push(path);
        },
      });
      const context: TabContext = {
        tabId: 't1',
        setTitle: (title) => fixture.titles.push(title),
        setDirty: () => undefined,
        symbolsChanged: () => undefined,
        stateChanged: () => (fixture.stateChanges += 1),
        services,
        t: translate,
      };
      const ssh: ConnectSshWithoutShell =
        options.ssh ??
        ((request) => {
          fixture.sshCalls.push(request);
          return Promise.resolve({ connectionId: 'ssh1', title: 'alice@example.com' });
        });
      const kind = createTransferTabKind({ connectSsh: ssh, api: () => api });
      return kind.render(host, kind.restore(state), context);
    },
  };
  return fixture;
}

const buttonNamed = (root: ParentNode, name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!found) throw new Error(`No button ${name}`);
  return found;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe('transfer tab', () => {
  it('shows saved sites and warns about plain FTP in quick connect', async () => {
    const { host, render } = setup();
    render({ target: null });
    await flush();
    expect(host.textContent).toContain('Work');
    const select = host.querySelector('select')!;
    const warning = host.querySelector<HTMLElement>('.kd-transfer-warning')!;
    expect(warning.hidden).toBe(true);
    select.value = 'ftp';
    select.dispatchEvent(new Event('change'));
    expect(warning.hidden).toBe(false);
    expect(warning.textContent).toBe('plainFtpWarning');
  });

  it('sends nothing for a tab opened from an address until Connect', async () => {
    const fixture = setup();
    const { api, host } = fixture;
    api.handle('ftp:connect', () => ({ connectionId: 'f9', title: 'host' }));
    fixture.render({
      target: { protocol: 'ftp', target: { host: 'host', port: 21, security: 'explicit' } },
      confirm: true,
    });
    await flush();
    expect(host.textContent).toContain('FTPS host:21');
    expect(api.calls).toEqual([]);
    expect(fixture.sshCalls).toEqual([]);
    buttonNamed(host, 'confirmConnect').click();
    await flush();
    expect(api.requests('ftp:connect')).toEqual([
      { target: { host: 'host', port: 21, security: 'explicit' } },
    ]);
  });

  it('connects to an FTP site, answers the password prompt and shows the panes', async () => {
    const fixture = setup({ projects: ['/home/me/project'] });
    const { api, host } = fixture;
    api.handle('ftp:connect', () => ({ connectionId: 'f1', title: 'Work' }));
    const tab = fixture.render({ target: null });
    await flush();
    const connectSite = host.querySelector<HTMLButtonElement>(
      'button[aria-label=\'connectTo {"name":"Work"}\']',
    )!;
    expect(connectSite.textContent).toBe('connect');
    connectSite.click();
    await flush();
    expect(api.requests('ftp:connect')).toEqual([{ target: { siteId: 's1' } }]);
    expect(tab.serialize()).toMatchObject({ connectionId: 'f1', remoteDir: '/www' });

    api.emit('ftp:prompt', {
      connectionId: 'f1',
      promptId: 'p1',
      prompt: { kind: 'password', server: 'alice@ftp.example.com:21', canSave: true },
    });
    host.querySelector<HTMLInputElement>('input[type=password]')!.value = 'pw';
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(api.requests('ftp:answer')).toEqual([
      { connectionId: 'f1', promptId: 'p1', answer: { kind: 'secret', value: 'pw', save: false } },
    ]);
    api.emit('ftp:status', { connectionId: 'f1', state: 'ready' });
    await flush();
    expect(fixture.titles.at(-1)).toBe('Work');
    expect(api.requests('transfer:fs:list')).toEqual([{ connectionId: 'f1', path: '/www' }]);
    expect(api.requests('transfer:local:list')).toEqual([{ path: '/home/me/project' }]);
    expect(tab.serialize()).toMatchObject({ localDir: '/home/me/project', remoteDir: '/www' });
    expect(host.querySelectorAll('[role=listbox]')).toHaveLength(3);
  });

  it('goes back to the start screen with the error when FTP fails', async () => {
    const fixture = setup();
    fixture.api.handle('ftp:connect', () => ({ connectionId: 'f1', title: 'x' }));
    fixture.render({ target: { protocol: 'ftp', target: { host: 'h', security: 'explicit' } } });
    await flush();
    fixture.api.emit('ftp:status', { connectionId: 'f1', state: 'error', message: 'Refused' });
    await flush();
    expect(fixture.host.querySelector('.kd-transfer-start [role=alert]')?.textContent).toBe(
      'Refused',
    );
  });

  it('connects over SFTP with the prompts in the tab', async () => {
    const fixture = setup();
    fixture.render({ target: { protocol: 'sftp', target: { profileId: 'p1' } } });
    await flush();
    expect(fixture.sshCalls[0]?.target).toEqual({ profileId: 'p1' });
    expect(fixture.host.contains(fixture.sshCalls[0]?.promptHost ?? null)).toBe(false);
    expect(fixture.api.requests('transfer:fs:realpath')).toEqual([
      { connectionId: 'ssh1', path: '.' },
    ]);
    expect(fixture.api.requests('transfer:fs:list')).toEqual([
      { connectionId: 'ssh1', path: '/home/alice' },
    ]);
  });

  it('lists a folder again once transfers into it finish', async () => {
    const fixture = setup({ projects: ['/home/me/project'] });
    fixture.render({ target: { protocol: 'sftp', target: { profileId: 'p1' } } });
    await flush();
    const before = {
      remote: fixture.api.requests('transfer:fs:list').length,
      local: fixture.api.requests('transfer:local:list').length,
    };
    const job = (jobId: string, extra: Partial<TransferJob>): TransferJob => ({
      jobId,
      batchId: 'b1',
      connectionId: 'ssh1',
      server: 'alice@example.com:22',
      direction: 'upload',
      localPath: `/home/me/project/${jobId}`,
      remotePath: `/home/alice/${jobId}`,
      bytesTotal: 10,
      bytesDone: 10,
      rate: 0,
      state: 'done',
      attempts: 1,
      ...extra,
    });
    // Two uploads finish, plus jobs that must not cause a listing.
    fixture.api.emit('transfer:queue', {
      jobs: [
        job('a', {}),
        job('b', {}),
        job('c', { state: 'running' }),
        job('d', { connectionId: 'other' }),
      ],
      removed: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await flush();
    expect(fixture.api.requests('transfer:fs:list').length).toBe(before.remote + 1);
    expect(fixture.api.requests('transfer:local:list').length).toBe(before.local);

    // A job already seen as done does not cause another listing. A download does, locally.
    fixture.api.emit('transfer:queue', {
      jobs: [job('a', {}), job('e', { direction: 'download' })],
      removed: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await flush();
    expect(fixture.api.requests('transfer:fs:list').length).toBe(before.remote + 1);
    expect(fixture.api.requests('transfer:local:list').length).toBe(before.local + 1);
  });

  it('asks for a local folder when neither the saved one nor a project can be listed', async () => {
    const fixture = setup();
    fixture.api.handle('ssh:attach', () => ({
      scrollback: '',
      state: 'ready',
      pendingPrompt: null,
    }));
    fixture.api.handle('transfer:local:pickFolder', () => ({ path: '/picked' }));
    fixture.render({
      target: { protocol: 'sftp', target: { host: 'example.com' } },
      connectionId: 'ssh1',
      localDir: '/not-granted',
      remoteDir: '/gone',
    });
    await flush();
    const local = fixture.host.querySelector<HTMLElement>('.kd-transfer-local')!;
    expect(local.querySelector('[role=status]')?.textContent).toContain('chooseLocalNotice');
    // The saved remote folder is gone, so the login folder opens.
    expect(fixture.api.requests('transfer:fs:list').map((r) => r.path)).toEqual([
      '/gone',
      '/home/alice',
    ]);
    buttonNamed(local.querySelector('[role=status]')!, 'chooseFolder').click();
    await flush();
    expect(fixture.api.requests('transfer:local:pickFolder')).toEqual([{}]);
    expect(fixture.api.requests('transfer:local:list').at(-1)).toEqual({ path: '/picked' });
  });

  it('shows a placeholder with Reconnect when a restored connection is gone', async () => {
    const fixture = setup();
    fixture.api.handle('ftp:attach', () => null);
    fixture.api.handle('ftp:connect', () => ({ connectionId: 'f2', title: 'Work' }));
    const tab = fixture.render({
      target: { protocol: 'ftp', target: { siteId: 's1' } },
      connectionId: 'f1',
    });
    await flush();
    expect(fixture.host.textContent).toContain('connectionGone');
    expect(fixture.api.requests('ftp:connect')).toHaveLength(0);
    buttonNamed(fixture.host, 'reconnect').click();
    await flush();
    expect(fixture.api.requests('ftp:connect')).toHaveLength(1);
    expect(tab.serialize().connectionId).toBe('f2');
  });

  it("moves the old SFTP connection's transfers after Reconnect", async () => {
    const fixture = setup();
    fixture.api.handle('ssh:attach', () => null);
    fixture.api.handle('transfer:queue:rebind', () => ({ rebound: true }));
    const tab = fixture.render({
      target: { protocol: 'sftp', target: { profileId: 'p1' } },
      connectionId: 'ssh-old',
    });
    await flush();
    buttonNamed(fixture.host, 'reconnect').click();
    await flush();
    expect(tab.serialize().connectionId).toBe('ssh1');
    expect(fixture.api.requests('transfer:queue:rebind')).toEqual([
      { from: 'ssh-old', to: 'ssh1' },
    ]);
  });

  it('does not ask to move transfers for a first SFTP connection', async () => {
    const fixture = setup();
    fixture.render({ target: { protocol: 'sftp', target: { profileId: 'p1' } } });
    await flush();
    expect(fixture.api.requests('transfer:queue:rebind')).toEqual([]);
  });

  it('attaches to a live FTP connection and shows its pending prompt', async () => {
    const fixture = setup();
    fixture.api.handle('ftp:attach', () => ({
      state: 'authenticating',
      title: 'Work',
      pendingPrompt: {
        promptId: 'p9',
        prompt: { kind: 'password', server: 'alice@ftp.example.com:21', canSave: false },
      },
    }));
    fixture.render({ target: { protocol: 'ftp', target: { siteId: 's1' } }, connectionId: 'f1' });
    await flush();
    expect(fixture.host.querySelector('input[type=password]')).not.toBeNull();
    fixture.host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(fixture.api.requests('ftp:answer')[0]).toMatchObject({
      connectionId: 'f1',
      promptId: 'p9',
    });
  });

  it('disconnects on close but not on dispose', async () => {
    const fixture = setup();
    fixture.api.handle('ftp:attach', () => ({
      state: 'ready',
      title: 'Work',
      pendingPrompt: null,
    }));
    const tab = fixture.render({
      target: { protocol: 'ftp', target: { siteId: 's1' } },
      connectionId: 'f1',
    });
    await flush();
    tab.dispose();
    expect(fixture.api.requests('ftp:disconnect')).toEqual([]);
    expect(fixture.api.listenerCount('ftp:status')).toBe(0);
    expect(fixture.api.listenerCount('transfer:queue')).toBe(0);

    const other = fixture.render({
      target: { protocol: 'ftp', target: { siteId: 's1' } },
      connectionId: 'f1',
    });
    await flush();
    await other.close?.();
    other.dispose();
    expect(fixture.api.requests('ftp:disconnect')).toEqual([{ connectionId: 'f1' }]);
  });

  it('lists queued and running transfers of its connection as a close risk', async () => {
    const fixture = setup();
    fixture.api.handle('ftp:attach', () => ({
      state: 'ready',
      title: 'Work',
      pendingPrompt: null,
    }));
    const job = (jobId: string, state: TransferJob['state'], connectionId = 'f1'): TransferJob => ({
      jobId,
      batchId: 'b1',
      connectionId,
      server: 'ftp.example.com:21',
      direction: 'upload',
      localPath: `/home/me/${jobId}`,
      remotePath: `/www/${jobId}`,
      bytesTotal: 10,
      bytesDone: 0,
      rate: 0,
      state,
      attempts: 0,
    });
    fixture.api.handle('transfer:queue:list', () => [
      job('a', 'queued'),
      job('b', 'running'),
      job('c', 'done'),
      job('d', 'running', 'other'),
    ]);
    const tab = fixture.render({
      target: { protocol: 'ftp', target: { siteId: 's1' } },
      connectionId: 'f1',
    });
    await flush();
    expect(await tab.closeRisks?.()).toEqual([
      { kind: 'transfer', label: 'closeRiskTransfers {"count":2}' },
    ]);
    fixture.api.handle('transfer:queue:list', () => [job('c', 'done')]);
    expect(await tab.closeRisks?.()).toEqual([]);
  });

  it('shows the placeholder when the connection ends while open', async () => {
    const fixture = setup();
    fixture.api.handle('ftp:attach', () => ({
      state: 'ready',
      title: 'Work',
      pendingPrompt: null,
    }));
    fixture.render({ target: { protocol: 'ftp', target: { siteId: 's1' } }, connectionId: 'f1' });
    await flush();
    fixture.api.emit('ftp:status', { connectionId: 'f1', state: 'error', message: 'Network down' });
    expect(fixture.host.textContent).toContain('Network down');
    expect(buttonNamed(fixture.host, 'reconnect')).toBeDefined();
  });

  it('opens a remote file for editing and queues uploads and deletes after confirming', async () => {
    const fixture = setup({ projects: ['/home/me'] });
    const { api, host } = fixture;
    api.handle('ftp:attach', () => ({ state: 'ready', title: 'Work', pendingPrompt: null }));
    api.handle('transfer:edit:open', () => ({ editId: 'e1', localPath: '/cache/e1/notes.txt' }));
    api.handle('transfer:queue:add', () => ({ batchId: 'b1' }));
    api.handle('dialog:message', () => ({ response: 0 }));
    fixture.render({ target: { protocol: 'ftp', target: { siteId: 's1' } }, connectionId: 'f1' });
    await flush();
    const remote = host.querySelector<HTMLElement>('.kd-transfer-remote')!;
    const local = host.querySelector<HTMLElement>('.kd-transfer-local')!;
    remote.querySelector<HTMLElement>('[role=option]')!.click();
    buttonNamed(remote, 'edit').click();
    await flush();
    expect(fixture.opened).toEqual(['/cache/e1/notes.txt']);

    local.querySelector<HTMLElement>('[role=option]')!.click();
    buttonNamed(local, 'upload').click();
    await flush();
    expect(api.requests('transfer:queue:add')).toEqual([
      {
        connectionId: 'f1',
        direction: 'upload',
        sources: ['/home/me/report.pdf'],
        targetDir: '/home/alice',
      },
    ]);

    buttonNamed(remote, 'delete').click();
    await flush();
    expect(api.requests('transfer:fs:delete')).toEqual([
      { connectionId: 'f1', paths: ['/home/alice/notes.txt'] },
    ]);
  });

  it('selects the right-clicked file before offering the remote menu', async () => {
    const fixture = setup({ projects: ['/home/me'] });
    const { api, host } = fixture;
    api.handle('ftp:attach', () => ({ state: 'ready', title: 'Work', pendingPrompt: null }));
    const tab = fixture.render({
      target: { protocol: 'ftp', target: { siteId: 's1' } },
      connectionId: 'f1',
    });
    await flush();
    const row = host.querySelector<HTMLElement>('.kd-transfer-remote [role=option]')!;
    expect(row.getAttribute('aria-selected')).toBe('false');
    const result = tab.contextMenu?.({
      target: row,
      x: 0,
      y: 0,
      source: 'mouse',
      shiftKey: false,
    });
    expect(row.getAttribute('aria-selected')).toBe('true');
    const download = Array.isArray(result)
      ? result.find((item) => item.type !== 'separator' && item.id === 'transfer.download')
      : undefined;
    expect(download).toMatchObject({ enabled: true });
  });
});

describe('remote edit status', () => {
  it('shows progress and asks about conflicts', async () => {
    const api = new FakeApi();
    api.handle('dialog:message', () => ({ response: 0 }));
    const status: (string | null)[] = [];
    const services = unavailableWorkbenchServices({
      showStatus: (message) => status.push(message),
      translate,
    });
    const stop = watchRemoteEdits(services, api);
    api.emit('transfer:edit:status', { editId: 'e1', remotePath: '/srv/a.txt', state: 'uploaded' });
    api.emit('transfer:edit:status', { editId: 'e1', remotePath: '/srv/a.txt', state: 'conflict' });
    await flush();
    expect(status[0]).toBe('transfer:editUploaded {"name":"a.txt"}');
    expect(api.requests('transfer:edit:resolve')).toEqual([{ editId: 'e1', action: 'overwrite' }]);
    stop();
    expect(api.listenerCount('transfer:edit:status')).toBe(0);
  });
});

describe('new transfer tab command', () => {
  it('opens a transfer tab', async () => {
    const opened: string[] = [];
    await newTransferTabCommand.run(
      unavailableWorkbenchServices({
        openTab: (kind) => {
          opened.push(kind);
          return 'tab';
        },
      }),
    );
    expect(opened).toEqual(['transfer']);
    expect(newTransferTabCommand.keybinding).toBe('CmdOrCtrl+Alt+T');
  });
});
