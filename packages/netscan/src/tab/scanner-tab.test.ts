// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatAddress,
  parseAddress,
  unavailableWorkbenchServices,
  type SavedScan,
  type ScanDiff,
  type ScanHost,
  type TabContext,
  type TabInstance,
} from '@boafodesk/contracts';
import { FakeApi, flush, host, status, summary, tabTranslate } from './fake-api';
import { createScannerTabKind } from './scanner-tab';
import type { ScannerTabState } from './tab-state';

const mounted: TabInstance<ScannerTabState>[] = [];

const SUBNETS = [
  { interface: 'en0', address: '192.168.1.5', cidr: '192.168.1.0/24', primary: true },
  { interface: 'utun3', address: '10.8.0.2', cidr: '10.8.0.0/24', primary: false },
];

interface Options {
  state?: Partial<ScannerTabState>;
  current?: { status: ReturnType<typeof status>; hosts: ScanHost[] } | null;
  saved?: ReturnType<typeof summary>[];
  oui?: { consented: boolean; downloading?: boolean; lastError?: string | null };
  platform?: string;
  prepare?: (api: FakeApi) => void;
}

async function setup(options: Options = {}) {
  const api = new FakeApi();
  api.platform = options.platform ?? 'linux';
  api.handle('scanner:subnets', () => SUBNETS);
  api.handle('scanner:targets:check', () => ({ error: null, addressCount: 256, scope: 'local' }));
  api.handle('scanner:current', () => options.current ?? null);
  api.handle('scanner:saved:list', () => options.saved ?? []);
  api.handle('scanner:oui:status', () => ({
    consented: options.oui?.consented ?? true,
    downloadedAt: null,
    entries: 0,
    downloading: options.oui?.downloading ?? false,
    lastError: options.oui?.lastError ?? null,
  }));
  // Main's part of link:resolve, with no saved sessions.
  api.handle('link:resolve', ({ text, kind }) => {
    const parsed = parseAddress(text, kind);
    if (!parsed.ok) return parsed;
    return { ...parsed, text: formatAddress(parsed.address), session: null, tunnel: null };
  });
  options.prepare?.(api);
  const opened: { kind: string; init: unknown; options: unknown }[] = [];
  const focused: string[] = [];
  const titles: string[] = [];
  const stateChanges: number[] = [];
  const context: TabContext = {
    tabId: 'tab1',
    setTitle: (title) => void titles.push(title),
    setDirty: () => undefined,
    symbolsChanged: () => undefined,
    stateChanged: () => void stateChanges.push(1),
    services: unavailableWorkbenchServices({
      openTab: (kind, init, tabOptions) => {
        opened.push({ kind, init, options: tabOptions });
        return 'new';
      },
      focusTab: (tabId) => void focused.push(tabId),
    }),
    t: tabTranslate,
  };
  const kind = createScannerTabKind({
    api: () => api,
    schedule: (run) => queueMicrotask(run),
    checkDelayMs: 0,
  });
  const element = document.createElement('div');
  document.body.append(element);
  const instance = kind.render(element, kind.create(options.state), context);
  mounted.push(instance);
  await flush();
  return { api, element, instance, opened, focused, titles, stateChanges, kind };
}

afterEach(() => {
  for (const instance of mounted.splice(0)) instance.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const rowIps = (root: ParentNode): string[] =>
  [...root.querySelectorAll<HTMLElement>('[role="row"][data-ip]')].map((row) => row.dataset['ip']!);
const buttonByText = (root: ParentNode, label: string): HTMLButtonElement => {
  const node = [...root.querySelectorAll('button')].find((item) => item.textContent === label);
  if (!node) throw new Error(`No button ${label}`);
  return node;
};
const click = (root: ParentNode, label: string): void => buttonByText(root, label).click();
const inputByLabel = (root: ParentNode, label: string): HTMLInputElement => {
  const node = [...root.querySelectorAll('label')].find((item) =>
    item.textContent?.startsWith(label),
  );
  const control =
    node?.querySelector('input') ?? document.getElementById(node?.getAttribute('for') ?? '');
  if (!(control instanceof HTMLInputElement)) throw new Error(`No input ${label}`);
  return control;
};
const selectByLabel = (root: ParentNode, label: string): HTMLSelectElement => {
  const node = [...root.querySelectorAll('label')].find((item) => item.textContent === label);
  const control = document.getElementById(node?.getAttribute('for') ?? '');
  if (!(control instanceof HTMLSelectElement)) throw new Error(`No select ${label}`);
  return control;
};
const type = (control: HTMLInputElement, value: string): void => {
  control.value = value;
  control.dispatchEvent(new Event('input', { bubbles: true }));
};
const choose = (control: HTMLSelectElement, value: string): void => {
  control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
};
const grid = (root: ParentNode): HTMLElement => root.querySelector<HTMLElement>('[role="grid"]')!;
const key = (target: HTMLElement, name: string, init: KeyboardEventInit = {}): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
};
const clickRow = (root: ParentNode, ip: string, init: MouseEventInit = {}): void => {
  root
    .querySelector(`[data-ip="${ip}"]`)!
    .dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
};
const dialog = (root: ParentNode): HTMLElement =>
  root.querySelector<HTMLElement>('.kd-netscan-dialog')!;

const done = (hosts: ScanHost[]) => ({ status: status({ phase: 'done' }), hosts });

describe('target bar', () => {
  it('preselects the primary subnet and checks it', async () => {
    const { api, element } = await setup();
    expect(inputByLabel(element, 'targetLabel').value).toBe('192.168.1.0/24');
    expect(selectByLabel(element, 'subnetLabel').value).toBe('192.168.1.0/24');
    expect(api.requests('scanner:targets:check')).toEqual([{ target: '192.168.1.0/24' }]);
    expect(element.textContent).toContain('addressCount {"count":256}');
  });

  it('shows an error and disables Start when the target does not parse', async () => {
    const { element } = await setup({
      prepare: (api) =>
        api.handle('scanner:targets:check', () => ({
          error: 'Not an address',
          addressCount: 0,
          scope: 'local',
        })),
    });
    expect(element.textContent).toContain('Not an address');
    expect(buttonByText(element, 'start').disabled).toBe(true);
  });

  it('warns about scope outside the local network', async () => {
    const { element } = await setup({
      prepare: (api) =>
        api.handle('scanner:targets:check', () => ({
          error: null,
          addressCount: 4,
          scope: 'public',
        })),
    });
    expect(element.querySelector('.kd-netscan-warn')?.textContent).toContain('scope.public');
  });

  it('checks typed text and lets a subnet pick replace it', async () => {
    const { api, element } = await setup();
    type(inputByLabel(element, 'targetLabel'), '10.0.0.5-40');
    await flush();
    expect(api.requests('scanner:targets:check').at(-1)).toEqual({ target: '10.0.0.5-40' });
    expect(selectByLabel(element, 'subnetLabel').value).toBe('');
    choose(selectByLabel(element, 'subnetLabel'), '10.8.0.0/24');
    expect(inputByLabel(element, 'targetLabel').value).toBe('10.8.0.0/24');
  });

  it('needs ports text for the custom profile', async () => {
    const { element } = await setup();
    choose(selectByLabel(element, 'portsLabel'), 'custom');
    expect(buttonByText(element, 'start').disabled).toBe(true);
    type(inputByLabel(element, 'customPortsLabel'), '22, 80');
    expect(buttonByText(element, 'start').disabled).toBe(false);
  });

  it('explains a custom port list it cannot use and keeps Start off', async () => {
    const { element } = await setup();
    choose(selectByLabel(element, 'portsLabel'), 'custom');
    const input = inputByLabel(element, 'customPortsLabel');
    expect(input.maxLength).toBe(1024);
    type(input, '22, 70000');
    expect(buttonByText(element, 'start').disabled).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(element.textContent).toContain('"70000" is not a port or port range.');
    type(input, '22, 8000-8100');
    expect(buttonByText(element, 'start').disabled).toBe(false);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(element.textContent).not.toContain('is not a port');
  });
});

describe('scan flow', () => {
  it('starts with the form values, then merges progress and host batches', async () => {
    const { api, element, titles } = await setup({
      prepare: (fake) => fake.handle('scanner:start', () => ({ scanId: 's1' })),
    });
    click(element, 'start');
    await flush();
    expect(api.requests('scanner:start')).toEqual([
      { target: '192.168.1.0/24', ports: { kind: 'common' }, resolveNames: true },
    ]);
    api.emit('scanner:progress', status({ done: 40, total: 256, hostsAlive: 1 }));
    api.emit('scanner:hosts', {
      scanId: 's1',
      hosts: [host('192.168.1.10', { mac: 'aa:bb:cc:00:00:01' })],
    });
    api.emit('scanner:hosts', {
      scanId: 's1',
      hosts: [host('192.168.1.2'), host('192.168.1.10', { mdnsName: 'printer.local' })],
    });
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.2', '192.168.1.10']);
    const row = element.querySelector('[data-ip="192.168.1.10"]')!;
    expect(row.textContent).toContain('printer.local');
    expect(element.querySelector('progress')?.value).toBe(40);
    expect(element.textContent).toContain('phase.discovery');
    expect(element.textContent).toContain('hostsAlive {"count":1}');
    expect(titles.at(-1)).toContain('192.168.1.0/24');
    expect(buttonByText(element, 'cancel').hidden).toBe(false);
  });

  it('stays idle when main resolves null', async () => {
    const { element, api, instance } = await setup({
      prepare: (fake) => fake.handle('scanner:start', () => null),
    });
    click(element, 'start');
    await flush();
    expect(api.requests('scanner:start')).toHaveLength(1);
    expect(element.querySelector('[role="alert"]:not(:empty)')).toBeNull();
    expect(instance.serialize().scanId).toBeNull();
    expect(buttonByText(element, 'start').disabled).toBe(false);
  });

  it('shows the message when start rejects', async () => {
    const { element } = await setup({
      prepare: (fake) =>
        fake.handle('scanner:start', () => {
          throw new Error('Another scan is running');
        }),
    });
    click(element, 'start');
    await flush();
    expect(
      element.querySelector('.kd-netscan-error[role="alert"]:not([hidden])')?.textContent,
    ).toContain('Another scan is running');
  });

  it('remembers the scan it started and cancels it on close', async () => {
    const { element, api, instance } = await setup({
      prepare: (fake) => fake.handle('scanner:start', () => ({ scanId: 's1' })),
    });
    click(element, 'start');
    await flush();
    api.emit('scanner:progress', status());
    expect(instance.serialize().scanId).toBe('s1');
    await instance.close?.();
    expect(api.requests('scanner:cancel')).toEqual([{ scanId: 's1' }]);
  });

  it('does not cancel a scan that another tab started', async () => {
    const { instance, api } = await setup({ current: { status: status(), hosts: [] } });
    await instance.close?.();
    expect(api.requests('scanner:cancel')).toEqual([]);
  });

  it('does not cancel an own scan that already finished', async () => {
    const { instance, api } = await setup({ state: { scanId: 's1' }, current: done([]) });
    await instance.close?.();
    expect(api.requests('scanner:cancel')).toEqual([]);
  });

  it('catches up from the running scan and keeps ownership after a move', async () => {
    const { element, instance, api } = await setup({
      state: { scanId: 's1' },
      current: {
        status: status({ hostsAlive: 2 }),
        hosts: [host('192.168.1.3'), host('192.168.1.4')],
      },
    });
    expect(rowIps(element)).toEqual(['192.168.1.3', '192.168.1.4']);
    expect(instance.serialize().scanId).toBe('s1');
    expect(buttonByText(element, 'cancel').hidden).toBe(false);
    await instance.close?.();
    expect(api.requests('scanner:cancel')).toEqual([{ scanId: 's1' }]);
  });

  it('cancels the scan shown with Cancel', async () => {
    const { element, api } = await setup({ current: { status: status(), hosts: [] } });
    click(element, 'cancel');
    await flush();
    expect(api.requests('scanner:cancel')).toEqual([{ scanId: 's1' }]);
  });

  it('shows the permission screen for macOS and for other systems', async () => {
    const denied = { status: status({ permissionDenied: true, phase: 'error' }), hosts: [] };
    const mac = await setup({ current: denied, platform: 'darwin' });
    expect(mac.element.textContent).toContain('permissionMac');
    const other = await setup({ current: denied, platform: 'linux' });
    expect(other.element.textContent).toContain('permissionOther');
    const fine = await setup({ current: { status: status(), hosts: [] } });
    expect(fine.element.textContent).not.toContain('permissionTitle');
  });
});

describe('results grid', () => {
  const hosts = [
    host('192.168.1.100', { mdnsName: 'zeta.local', vendor: 'Acme', rttMs: 5 }),
    host('192.168.1.9', {
      reverseDns: 'alpha.lan',
      rttMs: 1,
      openPorts: [{ port: 22, service: 'ssh' }],
    }),
    host('192.168.1.20', { netbiosName: 'MID', mac: 'aa:bb:cc:dd:ee:ff', rttMs: null }),
    host('192.168.1.30', { alive: false }),
  ];

  it('sorts IP addresses numerically and skips hosts that did not answer', async () => {
    const { element } = await setup({ current: done(hosts) });
    expect(rowIps(element)).toEqual(['192.168.1.9', '192.168.1.20', '192.168.1.100']);
  });

  it('sorts by a column and flips the direction, nulls last', async () => {
    const { element } = await setup({ current: done(hosts) });
    const sort = buttonByText(element, 'column.rtt');
    sort.click();
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.9', '192.168.1.100', '192.168.1.20']);
    expect(sort.parentElement?.getAttribute('aria-sort')).toBe('ascending');
    sort.click();
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.100', '192.168.1.9', '192.168.1.20']);
    buttonByText(element, 'column.name').click();
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.9', '192.168.1.20', '192.168.1.100']);
  });

  it('filters by any field, including ports and service names', async () => {
    const { element } = await setup({ current: done(hosts) });
    const filter = inputByLabel(element, 'filterLabel');
    type(filter, 'ssh');
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.9']);
    type(filter, 'AA:BB');
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.20']);
    type(filter, 'nothing here');
    await flush();
    expect(rowIps(element)).toEqual([]);
    expect(element.textContent).toContain('resultsNoMatch');
  });

  it('has grid roles and labels', async () => {
    const { element } = await setup({ current: done(hosts) });
    const table = grid(element);
    expect(table.getAttribute('aria-label')).toBe('gridLabel');
    expect(table.getAttribute('aria-rowcount')).toBe('4');
    expect(element.querySelectorAll('[role="columnheader"]')).toHaveLength(6);
    expect(element.querySelectorAll('[role="row"][data-ip] [role="gridcell"]')).toHaveLength(18);
  });

  it('moves and selects with the keyboard', async () => {
    const { element } = await setup({ current: done(hosts) });
    const table = grid(element);
    const selected = (): string[] =>
      [...element.querySelectorAll<HTMLElement>('[aria-selected="true"]')].map(
        (row) => row.dataset['ip']!,
      );
    key(table, 'ArrowDown');
    await flush();
    expect(selected()).toEqual(['192.168.1.9']);
    key(table, 'ArrowDown');
    key(table, 'ArrowDown', { shiftKey: true });
    await flush();
    expect(selected()).toEqual(['192.168.1.20', '192.168.1.100']);
    expect(table.getAttribute('aria-activedescendant')).toContain('192-168-1-100');
    key(table, 'Home');
    await flush();
    expect(selected()).toEqual(['192.168.1.9']);
  });

  it('keeps a /16 responsive by drawing only the rows in view', async () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      host(`10.1.${Math.floor(i / 250)}.${(i % 250) + 1}`),
    );
    const { element } = await setup({ current: done(many) });
    expect(grid(element).dataset['rowCount']).toBe('5000');
    expect(rowIps(element).length).toBeLessThan(60);
    expect(element.textContent).toContain('resultsCountAll {"total":5000}');
  });
});

describe('host actions', () => {
  const found = [
    host('192.168.1.9', {
      mac: 'aa:bb:cc:dd:ee:ff',
      mdnsName: 'box.local',
      openPorts: [
        { port: 2222, service: 'ssh' },
        { port: 443, service: 'https' },
      ],
    }),
    host('192.168.1.20'),
  ];

  /** The kind and address of each opened tab. */
  const links = (opened: { kind: string; init: unknown }[]) =>
    opened.map((tab) => [tab.kind, (tab.init as { link: { text: string } }).link.text]);

  it('opens SSH and SFTP from the IP address and the SSH port, never the name', async () => {
    const { element, opened, api } = await setup({ current: done(found) });
    clickRow(element, '192.168.1.9');
    await flush();
    click(element, 'openSsh');
    await flush();
    click(element, 'openSftp');
    await flush();
    expect(links(opened)).toEqual([
      ['ssh', 'ssh://192.168.1.9:2222'],
      ['transfer', 'sftp://192.168.1.9:2222'],
    ]);
    expect(api.requests('link:resolve')).toEqual([
      { text: 'ssh://192.168.1.9:2222', remember: false },
      { text: 'sftp://192.168.1.9:2222', remember: false },
    ]);
    expect(JSON.stringify(opened)).not.toContain('box.local');
  });

  it('opens each kind for its open port', async () => {
    const hosts = [
      host('192.168.1.40', {
        openPorts: [
          { port: 21, service: 'ftp' },
          { port: 5902, service: null },
          { port: 8080, service: null },
        ],
      }),
    ];
    const { element, opened } = await setup({ current: done(hosts) });
    clickRow(element, '192.168.1.40');
    await flush();
    const names = [...element.querySelectorAll('button')].map((b) => b.textContent);
    expect(names).not.toContain('openSsh');
    for (const name of ['openFtp', 'openFtps', 'openVnc', 'openApi']) {
      click(element, name);
      await flush();
    }
    expect(links(opened)).toEqual([
      ['transfer', 'ftp://192.168.1.40'],
      ['transfer', 'ftps://192.168.1.40'],
      ['vnc', 'vnc://192.168.1.40:5902'],
      ['api-request', 'http://192.168.1.40:8080/'],
    ]);
  });

  it('offers Open in VNC viewer only for hosts with a port from 5900 to 5910', async () => {
    const hosts = [
      host('192.168.1.30', { openPorts: [{ port: 5901, service: 'vnc' }] }),
      host('192.168.1.31', { openPorts: [{ port: 5911, service: null }] }),
    ];
    const { element, opened } = await setup({ current: done(hosts) });
    clickRow(element, '192.168.1.31');
    await flush();
    expect([...element.querySelectorAll('button')].some((b) => b.textContent === 'openVnc')).toBe(
      false,
    );
    clickRow(element, '192.168.1.30');
    await flush();
    click(element, 'openVnc');
    await flush();
    expect(links(opened)).toEqual([['vnc', 'vnc://192.168.1.30:5901']]);
  });

  it('uses port 22 when the ports were not scanned', async () => {
    const { element, opened } = await setup({ current: done(found) });
    clickRow(element, '192.168.1.20');
    await flush();
    click(element, 'openSsh');
    await flush();
    expect(links(opened)).toEqual([['ssh', 'ssh://192.168.1.20']]);
  });

  it('copies the IP addresses', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { element } = await setup({ current: done(found) });
    clickRow(element, '192.168.1.9');
    await flush();
    click(element, 'copyAddress');
    await flush();
    expect(writeText).toHaveBeenCalledWith('192.168.1.9');
    vi.unstubAllGlobals();
  });

  it('opens one network tools tab for the first selected host', async () => {
    const { element, opened, focused } = await setup({ current: done(found) });
    clickRow(element, '192.168.1.9');
    await flush();
    click(element, 'netTools');
    expect(opened).toEqual([
      { kind: 'net-tools', init: { target: '192.168.1.9' }, options: undefined },
    ]);
    expect(focused).toEqual(['new']);
  });

  it('opens a web address through window.open and disables it without web ports', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { element } = await setup({ current: done(found) });
    clickRow(element, '192.168.1.20');
    await flush();
    expect(buttonByText(element, 'openBrowser').disabled).toBe(true);
    clickRow(element, '192.168.1.9');
    await flush();
    click(element, 'openBrowser');
    expect(open).toHaveBeenCalledWith('https://192.168.1.9/', '_blank', 'noopener,noreferrer');
  });

  it('sends Wake-on-LAN with the MAC address', async () => {
    const { element, api } = await setup({ current: done(found) });
    clickRow(element, '192.168.1.9');
    await flush();
    click(element, 'wake');
    await flush();
    expect(api.requests('scanner:wake')).toEqual([{ mac: 'aa:bb:cc:dd:ee:ff' }]);
    expect(element.textContent).toContain('wakeSent');
  });

  it('opens at most a few tabs at once', async () => {
    const many = Array.from({ length: 12 }, (_, i) => host(`192.168.1.${i + 1}`));
    const { element, opened } = await setup({ current: done(many) });
    key(grid(element), 'a', { ctrlKey: true });
    await flush();
    click(element, 'openSsh');
    await flush();
    await flush();
    expect(opened).toHaveLength(8);
    expect(element.textContent).toContain('tooManyTabs');
  });

  it('offers the host actions and a copy item in the row menu', async () => {
    const { element, instance } = await setup({ current: done(found) });
    const macCell = element.querySelector('[data-ip="192.168.1.9"] .kd-netscan-mac')!;
    const menu = instance.contextMenu?.({
      target: macCell,
      x: 0,
      y: 0,
      source: 'mouse',
      shiftKey: false,
    });
    const items = (Array.isArray(menu) ? menu : []) as {
      id?: string;
      role?: string;
      label?: string;
    }[];
    expect(items[0]).toMatchObject({ role: 'copy', label: 'copyMac' });
    expect(items.map((item) => item.id)).toContain('netscan.wake');
    expect(document.getSelection()?.toString()).toBe('aa:bb:cc:dd:ee:ff');
  });

  it('gives text fields the edit menu', async () => {
    const { element, instance } = await setup();
    const menu = instance.contextMenu?.({
      target: inputByLabel(element, 'filterLabel'),
      x: 0,
      y: 0,
      source: 'mouse',
      shiftKey: false,
    });
    expect(menu).toBe('edit');
  });
});

describe('saved scans', () => {
  const savedScan: SavedScan = {
    id: 7,
    name: 'Office',
    target: '192.168.1.0/24',
    startedAt: 1_700_000_000_000,
    hosts: [host('192.168.1.50', { vendor: 'Old' })],
  };

  it('saves the current scan with a name', async () => {
    const { element, api } = await setup({
      current: done([host('192.168.1.2')]),
      prepare: (fake) => fake.handle('scanner:saved:save', () => summary(1, 'Home')),
    });
    click(element, 'saveScan');
    dialog(element).querySelector('input')!.value = 'Home';
    click(dialog(element), 'saveConfirm');
    await flush();
    expect(api.requests('scanner:saved:save')).toEqual([{ scanId: 's1', name: 'Home' }]);
    expect(element.querySelector('.kd-netscan-dialog')).toBeNull();
  });

  it('disables saving while the scan runs', async () => {
    const { element } = await setup({ current: { status: status(), hosts: [] } });
    expect(buttonByText(element, 'saveScan').disabled).toBe(true);
  });

  it('lists saved scans and refreshes on savedChanged', async () => {
    const { element, api } = await setup({ saved: [summary(7, 'Office')] });
    expect(element.querySelectorAll('[data-saved-id]')).toHaveLength(1);
    api.handle('scanner:saved:list', () => [summary(7, 'Office'), summary(8, 'Lab')]);
    api.emit('scanner:savedChanged', {});
    await flush();
    expect(element.querySelectorAll('[data-saved-id]')).toHaveLength(2);
  });

  it('opens a saved scan read only, remembers it, and goes back', async () => {
    const { element, instance } = await setup({
      saved: [summary(7, 'Office')],
      current: done([host('192.168.1.2')]),
      prepare: (api) => api.handle('scanner:saved:get', () => savedScan),
    });
    click(element, 'openSaved');
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.50']);
    expect(instance.serialize().savedId).toBe(7);
    expect(buttonByText(element, 'saveScan').disabled).toBe(true);
    click(element, 'backToCurrent');
    await flush();
    expect(rowIps(element)).toEqual(['192.168.1.2']);
    expect(instance.serialize().savedId).toBeNull();
  });

  it('exports the saved scan when one is open and the current scan otherwise', async () => {
    const { element, api } = await setup({
      saved: [summary(7, 'Office')],
      current: done([]),
      prepare: (fake) => {
        fake.handle('scanner:saved:get', () => savedScan);
        fake.handle('scanner:export', () => ({ path: '/tmp/out.csv' }));
      },
    });
    click(element, 'exportCsv');
    await flush();
    click(element, 'openSaved');
    await flush();
    click(element, 'exportCsv');
    await flush();
    expect(api.requests('scanner:export')).toEqual([{ scanId: 's1' }, { savedId: 7 }]);
    expect(element.textContent).toContain('exportSaved');
  });

  it('renames through a prompt', async () => {
    const { element, api } = await setup({
      saved: [summary(7, 'Office')],
      prepare: (fake) => fake.handle('scanner:saved:rename', () => summary(7, 'HQ')),
    });
    click(element, 'renameSaved');
    const input = dialog(element).querySelector('input')!;
    expect(input.value).toBe('Office');
    input.value = 'HQ';
    click(dialog(element), 'renameConfirm');
    await flush();
    expect(api.requests('scanner:saved:rename')).toEqual([{ id: 7, name: 'HQ' }]);
  });

  it('deletes only after confirmation', async () => {
    const { element, api } = await setup({ saved: [summary(7, 'Office')] });
    click(element, 'deleteSaved');
    click(dialog(element), 'dialogCancel');
    await flush();
    expect(api.requests('scanner:saved:delete')).toEqual([]);
    click(element, 'deleteSaved');
    click(dialog(element), 'deleteConfirm');
    await flush();
    expect(api.requests('scanner:saved:delete')).toEqual([{ id: 7 }]);
  });

  it('restores the saved scan the tab showed', async () => {
    const { element } = await setup({
      state: { savedId: 7 },
      saved: [summary(7, 'Office')],
      prepare: (api) => api.handle('scanner:saved:get', () => savedScan),
    });
    expect(rowIps(element)).toEqual(['192.168.1.50']);
    expect(element.textContent).toContain('viewingSaved');
  });

  it('forgets a saved scan that is gone', async () => {
    const { instance } = await setup({
      state: { savedId: 9 },
      prepare: (api) =>
        api.handle('scanner:saved:get', () => {
          throw new Error('gone');
        }),
    });
    expect(instance.serialize().savedId).toBeNull();
  });
});

describe('compare', () => {
  const diff: ScanDiff = {
    added: [host('192.168.1.1', { mdnsName: 'new.local' })],
    removed: [host('192.168.1.2')],
    changed: [
      {
        before: host('192.168.1.7', { vendor: 'Old' }),
        after: host('192.168.1.7', { vendor: 'New', openPorts: [{ port: 80, service: 'http' }] }),
        fields: ['vendor', 'openPorts'],
      },
    ],
    unchanged: 4,
  };

  it('compares a saved scan with the current scan and highlights changed fields', async () => {
    const { element, api } = await setup({
      saved: [summary(7, 'Office')],
      current: done([]),
      prepare: (fake) => fake.handle('scanner:diff', () => diff),
    });
    click(element, 'compareRun');
    await flush();
    expect(api.requests('scanner:diff')).toEqual([
      { before: { savedId: 7 }, after: { scanId: 's1' } },
    ]);
    const result = element.querySelector('.kd-netscan-diff')!;
    expect(result.textContent).toContain('compareSummary');
    expect(result.querySelector('section[aria-label="diffAdded"] li')?.textContent).toContain(
      '192.168.1.1',
    );
    expect(result.querySelector('section[aria-label="diffRemoved"] li')?.textContent).toContain(
      '192.168.1.2',
    );
    const marks = [...result.querySelectorAll('section[aria-label="diffChanged"] mark')];
    expect(marks.map((mark) => mark.textContent)).toEqual([
      'diffChange {"before":"Old","after":"New"}',
      'diffChange {"before":"diffEmptyValue","after":"portWithService {\\"port\\":80,\\"service\\":\\"http\\"}"}',
    ]);
  });

  it('compares the saved scan with a scan that starts later', async () => {
    const { element, api } = await setup({
      saved: [summary(7, 'Office')],
      prepare: (fake) => fake.handle('scanner:diff', () => diff),
    });
    api.emit('scanner:progress', status());
    await flush();
    expect(selectByLabel(element, 'compareBefore').value).toBe('saved:7');
    expect(selectByLabel(element, 'compareAfter').value).not.toBe('saved:7');
  });

  it('refuses to compare a scan with itself', async () => {
    const { element, api } = await setup({ saved: [summary(7, 'Office')] });
    click(element, 'compareRun');
    await flush();
    expect(api.requests('scanner:diff')).toEqual([]);
  });

  it('shows the error when the diff fails', async () => {
    const { element } = await setup({
      saved: [summary(7, 'Office')],
      current: done([]),
      prepare: (api) =>
        api.handle('scanner:diff', () => {
          throw new Error('scan expired');
        }),
    });
    click(element, 'compareRun');
    await flush();
    expect(element.textContent).toContain('scan expired');
  });
});

describe('vendor list', () => {
  it('asks before downloading and shows nothing once consented', async () => {
    const asked = await setup({ oui: { consented: false } });
    expect(asked.element.textContent).toContain('ouiNotice');
    const consented = await setup({ oui: { consented: true } });
    expect(consented.element.textContent).not.toContain('ouiNotice');
  });

  it('downloads on request and follows the status events', async () => {
    const { element, api } = await setup({
      oui: { consented: false },
      prepare: (fake) =>
        fake.handle('scanner:oui:download', () => ({
          consented: true,
          downloadedAt: 1,
          entries: 5,
          downloading: false,
          lastError: null,
        })),
    });
    click(element, 'ouiDownload');
    await flush();
    expect(api.requests('scanner:oui:download')).toHaveLength(1);
    expect(element.textContent).not.toContain('ouiNotice');
    api.emit('scanner:oui', {
      consented: true,
      downloadedAt: null,
      entries: 0,
      downloading: true,
      lastError: null,
    });
    expect(element.textContent).toContain('ouiDownloading');
  });

  it('shows a failed download and offers another try', async () => {
    const { element } = await setup({
      oui: { consented: false },
      prepare: (api) =>
        api.handle('scanner:oui:download', () => {
          throw new Error('offline');
        }),
    });
    click(element, 'ouiDownload');
    await flush();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain('offline');
    expect(buttonByText(element, 'ouiRetry')).toBeDefined();
  });

  it('hides the notice for Not now and remembers it', async () => {
    const { element, instance } = await setup({ oui: { consented: false } });
    click(element, 'ouiNotNow');
    expect(element.textContent).not.toContain('ouiNotice');
    expect(instance.serialize().vendorNoticeDismissed).toBe(true);
  });
});

describe('tab state', () => {
  it('saves the form values and restores them', async () => {
    const first = await setup();
    type(inputByLabel(first.element, 'targetLabel'), '10.0.0.5');
    choose(selectByLabel(first.element, 'portsLabel'), 'custom');
    type(inputByLabel(first.element, 'customPortsLabel'), '22');
    const names = inputByLabel(first.element, 'resolveNamesLabel');
    names.checked = false;
    names.dispatchEvent(new Event('change', { bubbles: true }));
    const saved = first.instance.serialize();
    expect(saved).toMatchObject({
      target: '10.0.0.5',
      profile: 'custom',
      customPorts: '22',
      resolveNames: false,
    });
    expect(first.stateChanges.length).toBeGreaterThan(0);
    const second = await setup({ state: first.kind.restore(JSON.parse(JSON.stringify(saved))) });
    expect(inputByLabel(second.element, 'targetLabel').value).toBe('10.0.0.5');
    expect(selectByLabel(second.element, 'portsLabel').value).toBe('custom');
    expect(inputByLabel(second.element, 'customPortsLabel').value).toBe('22');
    expect(inputByLabel(second.element, 'resolveNamesLabel').checked).toBe(false);
  });

  it('removes its event listeners on dispose', async () => {
    const { api, instance } = await setup();
    expect(api.listenerCount('scanner:progress')).toBe(1);
    instance.dispose();
    expect(api.listenerCount('scanner:progress')).toBe(0);
    expect(api.listenerCount('scanner:hosts')).toBe(0);
  });

  it('separates control bars from virtualized grid rows and keeps header and body in one scroller', async () => {
    const { element } = await setup({ current: done([host('192.168.1.5')]) });
    const controls = [...element.querySelectorAll('.kd-netscan-controls')];
    expect(controls.length).toBeGreaterThan(0);
    for (const bar of controls) {
      expect(bar.classList.contains('kd-netscan-grid-row')).toBe(false);
    }
    const scroller = element.querySelector('.kd-netscan-scroller');
    expect(scroller?.querySelector('.kd-netscan-header')).not.toBeNull();
    expect(scroller?.querySelector('.kd-netscan-body .kd-netscan-grid-row')).not.toBeNull();
    expect(scroller?.querySelector('.kd-netscan-rtt')).not.toBeNull();
  });

  it('renders scan summary badges and primitive UI classes', async () => {
    const { element } = await setup({
      current: done([
        host('192.168.1.5', {
          openPorts: [
            { port: 22, service: 'ssh' },
            { port: 80, service: 'http' },
          ],
        }),
      ]),
    });
    const badges = [...element.querySelectorAll('.kd-badge')]
      .filter((node) => !node.hasAttribute('hidden'))
      .map((node) => node.textContent);
    expect(badges).toContain('scopeBadge.local');
    expect(badges).toContain('phase.done');
    expect(badges).toContain('hostsAlive {"count":2}');
    expect(badges).toContain('openPortsCount {"count":2}');
    expect(buttonByText(element, 'start').classList.contains('kd-btn-primary')).toBe(true);
    expect(element.querySelectorAll('.kd-card').length).toBeGreaterThan(0);

    click(element, 'saveScan');
    const modal = dialog(element);
    expect(modal.querySelector('.kd-dialog-title')).not.toBeNull();
    expect(modal.querySelector('.kd-dialog-body')).not.toBeNull();
    expect(modal.querySelector('.kd-dialog-actions')).not.toBeNull();
    expect(modal.querySelector('.kd-btn-primary')).not.toBeNull();
  });
});
