// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { FakeApi, flush, translate } from './fake-api';
import { quickConnectTarget, StartScreen } from './start-screen';
import type { TransferTarget } from './tab-state';

afterEach(() => {
  document.body.replaceChildren();
});

describe('quickConnectTarget', () => {
  it('builds SFTP and FTP targets', () => {
    expect(
      quickConnectTarget({ protocol: 'sftp', host: ' example.com ', port: '', username: 'me' }),
    ).toEqual({
      protocol: 'sftp',
      target: { host: 'example.com', username: 'me' },
    });
    expect(
      quickConnectTarget({ protocol: 'ftps-implicit', host: 'h', port: '990', username: '' }),
    ).toEqual({
      protocol: 'ftp',
      target: { host: 'h', port: 990, security: 'implicit' },
    });
    expect(
      quickConnectTarget({ protocol: 'ftp', host: 'h', port: '', username: '' })?.target,
    ).toMatchObject({
      security: 'none',
    });
  });

  it('adds a key file to SFTP targets only', () => {
    const fields = { host: 'h', port: '', username: 'me', keyFile: ' /k/server.pem ' };
    expect(quickConnectTarget({ ...fields, protocol: 'sftp' })?.target).toEqual({
      host: 'h',
      username: 'me',
      identityFile: '/k/server.pem',
    });
    expect(quickConnectTarget({ ...fields, protocol: 'sftp', keyFile: '  ' })?.target).toEqual({
      host: 'h',
      username: 'me',
    });
    expect(quickConnectTarget({ ...fields, protocol: 'ftp' })?.target).not.toHaveProperty(
      'identityFile',
    );
  });

  it('refuses empty hosts and bad ports', () => {
    expect(quickConnectTarget({ protocol: 'ftp', host: '', port: '', username: '' })).toBeNull();
    expect(quickConnectTarget({ protocol: 'ftp', host: 'a b', port: '', username: '' })).toBeNull();
    expect(
      quickConnectTarget({ protocol: 'ftp', host: 'h', port: '70000', username: '' }),
    ).toBeNull();
  });
});

describe('StartScreen site editor', () => {
  it('saves a new site with its password', async () => {
    const api = new FakeApi();
    api.handle('transfer:sites:list', () => []);
    api.handle('ssh:profiles:list', () => []);
    api.handle('transfer:sites:save', ({ site }) => ({
      ...site,
      folder: '',
      security: 'explicit',
      hasPassword: true,
    }));
    const connected: TransferTarget[] = [];
    const screen = new StartScreen({
      api,
      t: translate,
      connect: (target) => connected.push(target),
      importSessions: () => Promise.resolve(),
    });
    document.body.append(screen.element);
    await screen.load();
    [...screen.element.querySelectorAll('button')]
      .find((b) => b.textContent === 'addSite')!
      .click();
    const form = screen.element.querySelector<HTMLFormElement>('form[aria-label="addSite"]')!;
    const byLabel = (label: string): HTMLInputElement | HTMLSelectElement =>
      document.getElementById(
        [...form.querySelectorAll('label')].find((l) => l.textContent === label)!.htmlFor,
      ) as HTMLInputElement | HTMLSelectElement;
    byLabel('siteName').value = 'Home';
    byLabel('host').value = 'ftp.home.lan';
    byLabel('usernameOptional').value = 'me';
    byLabel('passwordOptional').value = 'pw';
    const security = byLabel('security') as HTMLSelectElement;
    security.value = 'none';
    security.dispatchEvent(new Event('change'));
    expect(form.querySelector<HTMLElement>('.kd-transfer-warning')?.hidden).toBe(false);
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    const [saved] = api.requests('transfer:sites:save');
    expect(saved).toMatchObject({
      site: { name: 'Home', host: 'ftp.home.lan', username: 'me', security: 'none' },
      password: 'pw',
    });
    expect(screen.element.querySelector('form[aria-label="addSite"]')).toBeNull();
    const addBtn = [...screen.element.querySelectorAll('button')].find(
      (b) => b.textContent === 'addSite',
    );
    expect(document.activeElement).toBe(addBtn);
  });

  it('connects with quick connect', async () => {
    const api = new FakeApi();
    api.handle('transfer:sites:list', () => []);
    api.handle('ssh:profiles:list', () => []);
    const connected: TransferTarget[] = [];
    const screen = new StartScreen({
      api,
      t: translate,
      connect: (target) => connected.push(target),
      importSessions: () => Promise.resolve(),
    });
    document.body.append(screen.element);
    await screen.load();
    const form = screen.element.querySelector<HTMLFormElement>('form')!;
    const [host] = form.querySelectorAll<HTMLInputElement>('input');
    host!.value = 'example.com';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(connected).toEqual([{ protocol: 'sftp', target: { host: 'example.com' } }]);
  });

  it('connects with a key file picked with Browse, shown for SFTP only', async () => {
    const api = new FakeApi();
    api.handle('transfer:sites:list', () => []);
    api.handle('ssh:profiles:list', () => []);
    api.handle('ssh:pickKeyFile', () => ({ path: '/keys/server.pem' }));
    const connected: TransferTarget[] = [];
    const screen = new StartScreen({
      api,
      t: translate,
      connect: (target) => connected.push(target),
      importSessions: () => Promise.resolve(),
    });
    document.body.append(screen.element);
    await screen.load();
    const form = screen.element.querySelector<HTMLFormElement>('form')!;
    const protocol = form.querySelector('select')!;
    const keyFile = form.querySelector<HTMLInputElement>('.kd-transfer-key-file')!;
    const keyRow = keyFile.closest<HTMLElement>('.kd-sftp-row')!;
    expect(keyRow.hidden).toBe(false);
    protocol.value = 'ftp';
    protocol.dispatchEvent(new Event('change'));
    expect(keyRow.hidden).toBe(true);
    protocol.value = 'sftp';
    protocol.dispatchEvent(new Event('change'));
    expect(keyRow.hidden).toBe(false);

    [...form.querySelectorAll('button')].find((b) => b.textContent === 'browseKeyFile')!.click();
    await flush();
    expect(keyFile.value).toBe('/keys/server.pem');
    form.querySelector<HTMLInputElement>('input')!.value = 'example.com';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(connected).toEqual([
      { protocol: 'sftp', target: { host: 'example.com', identityFile: '/keys/server.pem' } },
    ]);
  });

  it('runs the import and shows its failure', async () => {
    const api = new FakeApi();
    api.handle('transfer:sites:list', () => []);
    api.handle('ssh:profiles:list', () => []);
    let runs = 0;
    const screen = new StartScreen({
      api,
      t: translate,
      connect: () => undefined,
      importSessions: () => {
        runs += 1;
        return Promise.reject(new Error('no command'));
      },
    });
    document.body.append(screen.element);
    await screen.load();
    [...screen.element.querySelectorAll('button')]
      .find((b) => b.textContent === 'importSessions')!
      .click();
    await flush();
    expect(runs).toBe(1);
    expect(screen.element.querySelector('[role="alert"]')?.textContent).toBe('no command');
  });
});
