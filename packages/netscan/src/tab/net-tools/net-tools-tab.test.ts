// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type NetToolEvent,
  type NetToolsCapabilities,
  type TabContext,
  type TabInstance,
} from '@boafodesk/contracts';
import { FakeApi, flush, tabTranslate } from '../fake-api';
import { createNetToolsTabKind } from './net-tools-tab';
import type { NetToolsTabInit, NetToolsTabState } from './state';

const mounted: TabInstance<NetToolsTabState>[] = [];

interface Options {
  init?: NetToolsTabInit;
  capabilities?: NetToolsCapabilities;
  capabilitiesError?: string;
}

async function setup(options: Options = {}) {
  const api = new FakeApi();
  api.handle('nettools:capabilities', () => {
    if (options.capabilitiesError) throw new Error(options.capabilitiesError);
    return options.capabilities ?? { ping: true, traceroute: 'available' };
  });
  const titles: string[] = [];
  const stateChanges: number[] = [];
  const context: TabContext = {
    tabId: 'tab1',
    setTitle: (title) => void titles.push(title),
    setDirty: () => undefined,
    symbolsChanged: () => undefined,
    stateChanged: () => void stateChanges.push(1),
    services: unavailableWorkbenchServices(),
    t: tabTranslate,
  };
  const kind = createNetToolsTabKind({ api: () => api });
  const element = document.createElement('div');
  document.body.append(element);
  const instance = kind.render(element, kind.create(options.init), context);
  mounted.push(instance);
  await flush();
  return { api, element, instance, titles, stateChanges, kind, context };
}

afterEach(() => {
  for (const instance of mounted.splice(0)) instance.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const page = (root: ParentNode, id: string): HTMLElement => {
  const node = root.querySelector<HTMLElement>(`[data-page="${id}"]`);
  if (!node) throw new Error(`No page ${id}`);
  return node;
};
const tabButtons = (root: ParentNode): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>('[role="tab"]'),
];
const tabByName = (root: ParentNode, name: string): HTMLElement => {
  const node = tabButtons(root).find((item) => item.textContent === name);
  if (!node) throw new Error(`No tab ${name}`);
  return node;
};
const buttonByText = (root: ParentNode, label: string): HTMLButtonElement => {
  const node = [...root.querySelectorAll('button')].find((item) => item.textContent === label);
  if (!node) throw new Error(`No button ${label}`);
  return node;
};
const controlByLabel = <T extends HTMLElement>(root: ParentNode, label: string): T => {
  const node = [...root.querySelectorAll('label')].find((item) => item.textContent === label);
  const control = document.getElementById(node?.getAttribute('for') ?? '');
  if (!control) throw new Error(`No control ${label}`);
  return control as T;
};
const type = (control: HTMLInputElement, value: string): void => {
  control.value = value;
  control.dispatchEvent(new Event('input', { bubbles: true }));
};
const choose = (control: HTMLSelectElement, value: string): void => {
  control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
};
const submit = (root: ParentNode): void => {
  const form = root.querySelector('form');
  form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
};
const key = (node: HTMLElement, name: string): void => {
  node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
};

/** Starts a run on a page and returns its run id. */
async function startRun(api: FakeApi, root: HTMLElement, startLabel: string): Promise<string> {
  buttonByText(root, startLabel).click();
  await flush();
  const request = api.requests('nettools:start').at(-1);
  if (!request) throw new Error('No start request');
  return request.runId;
}

const emit = (api: FakeApi, runId: string, event: NetToolEvent): void =>
  api.emit('nettools:event', { runId, event });

describe('layout', () => {
  it('shows six pages in a tab list and the ping page first', async () => {
    const { element, titles } = await setup();
    expect(titles).toEqual(['netToolsTitle']);
    expect(element.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabButtons(element).map((tab) => tab.textContent)).toEqual([
      'nt.page.ping',
      'nt.page.traceroute',
      'nt.page.dns',
      'nt.page.ports',
      'nt.page.tls',
      'nt.page.subnet',
    ]);
    expect(page(element, 'ping').hidden).toBe(false);
    expect(page(element, 'dns').hidden).toBe(true);
    expect(tabByName(element, 'nt.page.ping').getAttribute('aria-selected')).toBe('true');
    const panel = page(element, 'ping');
    expect(
      document.getElementById(tabByName(element, 'nt.page.ping').getAttribute('aria-controls')!),
    ).toBe(panel);
    expect(panel.getAttribute('role')).toBe('tabpanel');
  });

  it('switches pages by click and by arrow keys', async () => {
    const { element, stateChanges } = await setup();
    tabByName(element, 'nt.page.dns').click();
    expect(page(element, 'dns').hidden).toBe(false);
    expect(page(element, 'ping').hidden).toBe(true);
    expect(stateChanges.length).toBeGreaterThan(0);

    key(tabByName(element, 'nt.page.dns'), 'ArrowRight');
    expect(page(element, 'ports').hidden).toBe(false);
    expect(document.activeElement).toBe(tabByName(element, 'nt.page.ports'));
    key(tabByName(element, 'nt.page.ports'), 'End');
    expect(page(element, 'subnet').hidden).toBe(false);
    key(tabByName(element, 'nt.page.subnet'), 'ArrowRight');
    expect(page(element, 'ping').hidden).toBe(false);
    key(tabByName(element, 'nt.page.ping'), 'ArrowLeft');
    expect(page(element, 'subnet').hidden).toBe(false);
    key(tabByName(element, 'nt.page.subnet'), 'Home');
    expect(page(element, 'ping').hidden).toBe(false);
    expect(tabByName(element, 'nt.page.ping').tabIndex).toBe(0);
    expect(tabByName(element, 'nt.page.dns').tabIndex).toBe(-1);
  });

  it('labels every control', async () => {
    const { element } = await setup();
    for (const control of element.querySelectorAll('input, select')) {
      expect(
        document.querySelector(`label[for="${control.id}"]`),
        control.outerHTML,
      ).not.toBeNull();
    }
  });
});

describe('state', () => {
  it('fills every target from init.target', async () => {
    const { element, instance } = await setup({ init: { target: '10.0.0.5' } });
    for (const id of ['ping', 'traceroute', 'ports', 'tls']) {
      expect(controlByLabel<HTMLInputElement>(page(element, id), 'nt.target').value).toBe(
        '10.0.0.5',
      );
    }
    expect(controlByLabel<HTMLInputElement>(page(element, 'dns'), 'nt.dns.name').value).toBe(
      '10.0.0.5',
    );
    expect(instance.serialize().tls.target).toBe('10.0.0.5');
  });

  it('opens on the saved page and restores inputs, not results', async () => {
    const first = await setup({ init: { page: 'ports' } });
    const ports = page(first.element, 'ports');
    type(controlByLabel(ports, 'nt.target'), 'example.com');
    type(controlByLabel(ports, 'nt.ports.list'), '22, 80');
    choose(controlByLabel(ports, 'nt.familyLabel'), '6');
    const ping = page(first.element, 'ping');
    type(controlByLabel(ping, 'nt.ping.count'), '12');
    ping.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    const saved = first.instance.serialize();
    expect(saved).toMatchObject({
      page: 'ports',
      ports: { target: 'example.com', ports: '22, 80', family: '6' },
      ping: { count: 12, continuous: true },
    });

    const second = await setup({ init: first.kind.restore(JSON.parse(JSON.stringify(saved))) });
    expect(page(second.element, 'ports').hidden).toBe(false);
    expect(
      controlByLabel<HTMLInputElement>(page(second.element, 'ports'), 'nt.ports.list').value,
    ).toBe('22, 80');
    expect(
      controlByLabel<HTMLInputElement>(page(second.element, 'ping'), 'nt.ping.count').disabled,
    ).toBe(true);
    expect(second.element.querySelectorAll('table').length).toBe(0);
  });

  it('reports a changed input', async () => {
    const { element, stateChanges } = await setup();
    const before = stateChanges.length;
    type(controlByLabel(page(element, 'ping'), 'nt.target'), 'a.example');
    expect(stateChanges.length).toBeGreaterThan(before);
  });
});

describe('capabilities', () => {
  it('says ping is not available and does not run', async () => {
    const { element, api } = await setup({
      capabilities: { ping: false, traceroute: 'available' },
    });
    const ping = page(element, 'ping');
    expect(ping.textContent).toContain('nt.ping.unavailable');
    expect(buttonByText(ping, 'nt.start.ping').disabled).toBe(true);
    type(controlByLabel(ping, 'nt.target'), 'example.com');
    submit(ping);
    await flush();
    expect(api.requests('nettools:start')).toHaveLength(0);
  });

  it('shows the install hint when traceroute is missing', async () => {
    const { element } = await setup({ capabilities: { ping: true, traceroute: 'missing' } });
    const trace = page(element, 'traceroute');
    expect(trace.textContent).toContain('nt.traceroute.missing');
    expect(buttonByText(trace, 'nt.start.traceroute').disabled).toBe(true);
    expect(tabByName(element, 'nt.page.traceroute')).toBeTruthy();
  });

  it('removes the traceroute page when it is hidden', async () => {
    const { element } = await setup({
      init: { page: 'traceroute' },
      capabilities: { ping: true, traceroute: 'hidden' },
    });
    expect(tabButtons(element).map((tab) => tab.textContent)).not.toContain('nt.page.traceroute');
    expect(element.querySelector('[data-page="traceroute"]')).toBeNull();
    expect(page(element, 'ping').hidden).toBe(false);
  });

  it('keeps working when the capability check fails', async () => {
    const { element } = await setup({ capabilitiesError: 'No main' });
    expect(
      element.querySelector('.kd-nettools')!.querySelector(':scope > [role="alert"]')!.textContent,
    ).toContain('nt.error.capabilitiesFailed');
    expect(buttonByText(page(element, 'ping'), 'nt.start.ping').disabled).toBe(false);
  });
});

describe('ping', () => {
  it('sends the job, shows stats from events, and stops', async () => {
    const { api, element } = await setup();
    const ping = page(element, 'ping');
    type(controlByLabel(ping, 'nt.target'), '  [2001:db8::1]  ');
    choose(controlByLabel(ping, 'nt.familyLabel'), '6');
    type(controlByLabel(ping, 'nt.ping.count'), '5');
    const runId = await startRun(api, ping, 'nt.start.ping');
    expect(runId).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(api.requests('nettools:start')).toEqual([
      { runId, job: { tool: 'ping', target: '2001:db8::1', family: '6', count: 5 } },
    ]);
    expect(api.listenerCount('nettools:event')).toBe(1);
    expect(buttonByText(ping, 'nt.stop').type).toBe('button');

    emit(api, runId, { type: 'resolved', address: '2001:db8::1' });
    emit(api, runId, { type: 'ping', seq: 1, rttMs: 10 });
    emit(api, runId, { type: 'ping', seq: 2, rttMs: null });
    emit(api, runId, { type: 'ping', seq: 3, rttMs: 30 });
    emit(api, 'other-run-id-1', { type: 'ping', seq: 4, rttMs: 999 });
    expect(ping.textContent).toContain('nt.resolved {"address":"2001:db8::1"}');
    const stats = ping.querySelector('.kd-nettools-stats')!.textContent!;
    expect(stats).toContain('"sent":3');
    expect(stats).toContain('"received":2');
    expect(stats).toContain('"max":"nt.ms {\\"ms\\":\\"30.0\\"}"');

    const chart = ping.querySelector('svg')!;
    expect(chart.getAttribute('role')).toBe('img');
    expect(chart.getAttribute('aria-label')).toBe(stats);
    expect(chart.querySelectorAll('circle')).toHaveLength(2);
    expect(chart.querySelectorAll('.kd-nettools-chart-lost')).toHaveLength(1);

    buttonByText(ping, 'nt.stop').click();
    await flush();
    expect(api.requests('nettools:cancel')).toEqual([{ runId }]);
    emit(api, runId, { type: 'finished', outcome: 'cancelled' });
    expect(buttonByText(ping, 'nt.start.ping').type).toBe('submit');
    expect(ping.textContent).toContain('nt.status.cancelled');
    expect(api.listenerCount('nettools:event')).toBe(0);
  });

  it('sends a null count for continuous ping and starts on Enter', async () => {
    const { api, element } = await setup();
    const ping = page(element, 'ping');
    type(controlByLabel(ping, 'nt.target'), 'example.com');
    ping.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    submit(ping);
    await flush();
    expect(api.requests('nettools:start')[0]?.job).toEqual({
      tool: 'ping',
      target: 'example.com',
      family: 'auto',
      count: null,
    });
  });

  it('runs one ping at a time per page but lets pages run together', async () => {
    const { api, element } = await setup();
    type(controlByLabel(page(element, 'ping'), 'nt.target'), 'example.com');
    type(controlByLabel(page(element, 'traceroute'), 'nt.target'), 'example.com');
    submit(page(element, 'ping'));
    submit(page(element, 'ping'));
    submit(page(element, 'traceroute'));
    await flush();
    expect(api.requests('nettools:start').map((request) => request.job.tool)).toEqual([
      'ping',
      'traceroute',
    ]);
  });

  it('shows the message of a failed run in an alert', async () => {
    const { api, element } = await setup();
    const ping = page(element, 'ping');
    type(controlByLabel(ping, 'nt.target'), 'example.com');
    const runId = await startRun(api, ping, 'nt.start.ping');
    emit(api, runId, { type: 'finished', outcome: 'error', message: 'Name not found' });
    expect(ping.querySelector('[role="alert"]')!.textContent).toBe('Name not found');
    expect(buttonByText(ping, 'nt.start.ping').disabled).toBe(false);
  });

  it('shows an error when main refuses to start', async () => {
    const { api, element } = await setup();
    api.handle('nettools:start', () => {
      throw new Error('Too many runs');
    });
    const ping = page(element, 'ping');
    type(controlByLabel(ping, 'nt.target'), 'example.com');
    submit(ping);
    await flush();
    expect(ping.querySelector('[role="alert"]')!.textContent).toContain('Too many runs');
    expect(api.listenerCount('nettools:event')).toBe(0);
    expect(buttonByText(ping, 'nt.start.ping').disabled).toBe(false);
  });

  it('copies the results as text, and disables Copy with none', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { api, element } = await setup();
    const ping = page(element, 'ping');
    expect(buttonByText(ping, 'nt.copy').disabled).toBe(true);
    type(controlByLabel(ping, 'nt.target'), 'example.com');
    const runId = await startRun(api, ping, 'nt.start.ping');
    emit(api, runId, { type: 'ping', seq: 1, rttMs: 12 });
    expect(buttonByText(ping, 'nt.copy').disabled).toBe(false);
    buttonByText(ping, 'nt.copy').click();
    await flush();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toContain('"sent":1');
  });
});

describe('invalid input', () => {
  it.each([
    ['ping', 'nt.start.ping', '', 'nt.error.targetRequired'],
    ['ping', 'nt.start.ping', 'bad host!', 'nt.error.targetInvalid'],
    ['traceroute', 'nt.start.traceroute', '1.2.3', 'nt.error.targetInvalid'],
    ['tls', 'nt.start.tls', 'a b', 'nt.error.targetInvalid'],
  ])('%s with %j shows %s and starts nothing', async (id, label, value, message) => {
    const { api, element } = await setup();
    const root = page(element, id);
    type(controlByLabel(root, 'nt.target'), value);
    buttonByText(root, label).click();
    submit(root);
    await flush();
    expect(root.querySelector('[role="alert"]')!.textContent).toBe(message);
    expect(api.requests('nettools:start')).toHaveLength(0);
  });

  it('rejects a bad count, a bad DNS server and a bad port list', async () => {
    const { api, element } = await setup();
    const ping = page(element, 'ping');
    type(controlByLabel(ping, 'nt.target'), 'example.com');
    type(controlByLabel(ping, 'nt.ping.count'), '5000');
    submit(ping);
    expect(ping.querySelector('[role="alert"]')!.textContent).toBe('nt.error.countInvalid');

    const dns = page(element, 'dns');
    type(controlByLabel(dns, 'nt.dns.name'), 'example.com');
    type(controlByLabel(dns, 'nt.dns.server'), 'dns.example');
    submit(dns);
    expect(dns.querySelector('[role="alert"]')!.textContent).toBe('nt.error.serverInvalid');

    const ports = page(element, 'ports');
    type(controlByLabel(ports, 'nt.target'), 'example.com');
    type(controlByLabel(ports, 'nt.ports.list'), '22, x');
    expect(ports.textContent).toContain('nt.error.portsInvalid');
    submit(ports);
    type(controlByLabel(ports, 'nt.ports.list'), '1-101');
    submit(ports);
    expect(ports.querySelector('[role="alert"]')!.textContent).toBe('nt.error.portsTooMany');

    const tls = page(element, 'tls');
    type(controlByLabel(tls, 'nt.target'), 'example.com');
    type(controlByLabel(tls, 'nt.tls.port'), '70000');
    submit(tls);
    expect(tls.querySelector('[role="alert"]')!.textContent).toBe('nt.error.portInvalid');
    await flush();
    expect(api.requests('nettools:start')).toHaveLength(0);
  });
});

describe('traceroute', () => {
  it('lists hops with names and lost probes', async () => {
    const { api, element } = await setup();
    const root = page(element, 'traceroute');
    type(controlByLabel(root, 'nt.target'), 'example.com');
    const runId = await startRun(api, root, 'nt.start.traceroute');
    expect(api.requests('nettools:start')[0]?.job).toEqual({
      tool: 'traceroute',
      target: 'example.com',
      family: 'auto',
    });
    emit(api, runId, { type: 'hop', hop: { hop: 2, addresses: [], rttMs: [null, null, null] } });
    emit(api, runId, {
      type: 'hop',
      hop: { hop: 1, addresses: ['192.168.1.1'], rttMs: [1.2, 1.1, null] },
    });
    emit(api, runId, { type: 'name', address: '192.168.1.1', name: 'router.lan' });
    const rows = [...root.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]![0]).toBe('1');
    expect(rows[0]![1]).toBe('192.168.1.1');
    expect(rows[0]![2]).toBe('router.lan');
    expect(rows[0]![3]).toContain('*');
    expect(rows[1]).toEqual(['2', '*', '', '*  *  *']);
  });
});

describe('dns lookup', () => {
  it('sends the job and shows the answer as text', async () => {
    const { api, element } = await setup();
    const root = page(element, 'dns');
    type(controlByLabel(root, 'nt.dns.name'), 'example.com');
    choose(controlByLabel(root, 'nt.dns.type'), 'MX');
    type(controlByLabel(root, 'nt.dns.server'), '9.9.9.9');
    expect(
      [...controlByLabel<HTMLSelectElement>(root, 'nt.dns.type').options].map((o) => o.value),
    ).toHaveLength(10);
    const runId = await startRun(api, root, 'nt.start.dns');
    expect(api.requests('nettools:start')[0]?.job).toEqual({
      tool: 'dns',
      name: 'example.com',
      type: 'MX',
      server: '9.9.9.9',
    });
    emit(api, runId, {
      type: 'dns',
      result: {
        server: '9.9.9.9',
        name: 'example.com',
        elapsedMs: 23.4,
        status: 'ok',
        records: ['10 <b>mail</b>.example.com'],
      },
    });
    expect(root.textContent).toContain('nt.dns.status.ok');
    expect(root.textContent).toContain('9.9.9.9');
    expect(root.querySelector('li')!.textContent).toBe('10 <b>mail</b>.example.com');
    expect(root.querySelector('b')).toBeNull();
  });

  it('sends a null server when the field is empty', async () => {
    const { api, element } = await setup();
    const root = page(element, 'dns');
    type(controlByLabel(root, 'nt.dns.name'), '_sip._tcp.example.com');
    submit(root);
    await flush();
    expect(api.requests('nettools:start')[0]?.job).toMatchObject({ server: null, type: 'A' });
  });
});

describe('port check', () => {
  it('sends the list text and shows results sorted by port', async () => {
    const { api, element } = await setup();
    const root = page(element, 'ports');
    type(controlByLabel(root, 'nt.target'), 'example.com');
    type(controlByLabel(root, 'nt.ports.list'), ' 22, 80, 8000-8010 ');
    expect(root.textContent).toContain('nt.ports.count {"count":13}');
    const runId = await startRun(api, root, 'nt.start.ports');
    expect(api.requests('nettools:start')[0]?.job).toEqual({
      tool: 'ports',
      target: 'example.com',
      family: 'auto',
      ports: '22, 80, 8000-8010',
    });
    emit(api, runId, { type: 'port', result: { port: 80, state: 'open', ms: 4.2, code: null } });
    emit(api, runId, {
      type: 'port',
      result: { port: 22, state: 'error', ms: null, code: 'EHOSTUNREACH' },
    });
    emit(api, runId, { type: 'port', result: { port: 443, state: 'closed', ms: 3, code: null } });
    const rows = [...root.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent),
    );
    expect(rows.map((row) => row[0])).toEqual(['22', '80', '443']);
    expect(rows[0]).toEqual(['22', 'nt.ports.state.error', 'EHOSTUNREACH']);
    expect(rows[1]![1]).toBe('nt.ports.state.open');
  });
});

describe('TLS certificate', () => {
  const result = {
    serverName: 'example.com',
    protocol: 'TLSv1.3',
    cipher: 'TLS_AES_256_GCM_SHA384',
    chain: [
      {
        subject: 'CN=example.com',
        issuer: 'CN=Test CA',
        altNames: ['DNS:example.com', 'DNS:www.example.com'],
        validFrom: '2026-01-01T00:00:00.000Z',
        validTo: '2027-01-01T00:00:00.000Z',
        serialNumber: '01AB',
        fingerprint256: 'AA:BB',
      },
      {
        subject: 'CN=Test CA',
        issuer: 'CN=Test CA',
        altNames: [],
        validFrom: '2020-01-01T00:00:00.000Z',
        validTo: '2040-01-01T00:00:00.000Z',
        serialNumber: '02',
        fingerprint256: 'CC:DD',
      },
    ],
    trusted: false,
    trustError: 'CERT_HAS_EXPIRED',
    nameMatches: true,
    daysToExpiry: -3,
    expired: true,
  };

  it('sends the job with the port and the server name for an address target', async () => {
    const { api, element } = await setup();
    const root = page(element, 'tls');
    type(controlByLabel(root, 'nt.target'), '10.0.0.5');
    type(controlByLabel(root, 'nt.tls.serverName'), 'example.com');
    const runId = await startRun(api, root, 'nt.start.tls');
    expect(api.requests('nettools:start')[0]?.job).toEqual({
      tool: 'tls',
      target: '10.0.0.5',
      family: 'auto',
      port: 443,
      serverName: 'example.com',
    });
    emit(api, runId, { type: 'tls', result });
    const text = root.textContent!;
    expect(text).toContain('CERT_HAS_EXPIRED');
    expect(text).toContain('nt.tls.expired {"days":3}');
    expect(text).toContain('TLSv1.3');
    expect(text).toContain('DNS:example.com, DNS:www.example.com');
    expect(text).toContain('AA:BB');
    expect(text).toContain('CC:DD');
    expect(text).toContain('nt.tls.trustNote');
  });

  it('does not send the server name with a host name target', async () => {
    const { api, element } = await setup();
    const root = page(element, 'tls');
    type(controlByLabel(root, 'nt.target'), 'example.com');
    type(controlByLabel(root, 'nt.tls.port'), '8443');
    type(controlByLabel(root, 'nt.tls.serverName'), 'other.example');
    submit(root);
    await flush();
    expect(api.requests('nettools:start')[0]?.job).toMatchObject({ port: 8443, serverName: null });
  });
});

describe('subnet calculator', () => {
  it('calculates without any IPC and lists the split', async () => {
    const { api, element } = await setup();
    const root = page(element, 'subnet');
    type(controlByLabel(root, 'nt.subnet.input'), '192.168.1.77/24');
    type(controlByLabel(root, 'nt.subnet.split'), '26');
    submit(root);
    const text = root.textContent!;
    expect(text).toContain('192.168.1.0/24');
    expect(text).toContain('255.255.255.0');
    expect(text).toContain('192.168.1.255');
    expect(text).toContain('254');
    expect(text).toContain('nt.subnet.normalized');
    expect(text).toContain('192.168.1.192/26');
    expect(root.querySelectorAll('ul li')).toHaveLength(4);
    expect(api.calls.map((call) => call.channel)).toEqual(['nettools:capabilities']);
  });

  it('says how many more subnets are not shown', async () => {
    const { element } = await setup();
    const root = page(element, 'subnet');
    type(controlByLabel(root, 'nt.subnet.input'), '10.0.0.0/8');
    type(controlByLabel(root, 'nt.subnet.split'), '24');
    submit(root);
    expect(root.querySelectorAll('ul li')).toHaveLength(256);
    expect(root.textContent).toContain('nt.subnet.more {"count":"65280"}');
  });

  it('shows an error for bad input and for a bad split', async () => {
    const { element } = await setup();
    const root = page(element, 'subnet');
    type(controlByLabel(root, 'nt.subnet.input'), '192.168.1.10 255.0.255.0');
    submit(root);
    expect(root.querySelector('[role="alert"]')!.textContent).toBe('subnetError.maskGaps');
    type(controlByLabel(root, 'nt.subnet.input'), '192.168.1.0/24');
    type(controlByLabel(root, 'nt.subnet.split'), '24');
    submit(root);
    expect(root.querySelector('[role="alert"]')!.textContent).toBe('subnetError.splitLonger');
  });

  it('copies the results as text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { element } = await setup();
    const root = page(element, 'subnet');
    expect(buttonByText(root, 'nt.copy').disabled).toBe(true);
    type(controlByLabel(root, 'nt.subnet.input'), '2001:db8::1/64');
    submit(root);
    expect(buttonByText(root, 'nt.copy').disabled).toBe(false);
    buttonByText(root, 'nt.copy').click();
    await flush();
    expect(writeText.mock.calls[0]![0]).toContain('2001:db8::/64');
  });
});

describe('ending runs', () => {
  it('cancels every running run when the tab is disposed', async () => {
    const { api, element, instance } = await setup();
    type(controlByLabel(page(element, 'ping'), 'nt.target'), 'example.com');
    type(controlByLabel(page(element, 'traceroute'), 'nt.target'), 'example.com');
    const pingRun = await startRun(api, page(element, 'ping'), 'nt.start.ping');
    const traceRun = await startRun(api, page(element, 'traceroute'), 'nt.start.traceroute');
    instance.dispose();
    await flush();
    expect(
      api
        .requests('nettools:cancel')
        .map((request) => request.runId)
        .sort(),
    ).toEqual([pingRun, traceRun].sort());
    expect(api.listenerCount('nettools:event')).toBe(0);
  });

  it('cancels on close, once, and reports a running tool as a close risk', async () => {
    const { api, element, instance } = await setup();
    expect(instance.closeRisks?.()).toEqual([]);
    type(controlByLabel(page(element, 'ping'), 'nt.target'), 'example.com');
    const runId = await startRun(api, page(element, 'ping'), 'nt.start.ping');
    expect(instance.closeRisks?.()).toHaveLength(1);
    await instance.close?.();
    instance.dispose();
    await flush();
    expect(api.requests('nettools:cancel')).toEqual([{ runId }]);
  });

  it('cancels nothing when nothing runs', async () => {
    const { api, instance } = await setup();
    await instance.close?.();
    instance.dispose();
    expect(api.requests('nettools:cancel')).toHaveLength(0);
  });
});
