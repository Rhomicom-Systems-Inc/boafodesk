// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  unavailableWorkbenchServices,
  type SpeedNetwork,
  type SpeedTestStatus,
  type TabContext,
  type TabInstance,
} from '@boafodesk/contracts';
import { createDashboardTabKind } from './dashboard-tab';
import {
  disabledResponse,
  FakeApi,
  FakePlot,
  FakeSettings,
  flush,
  history,
  network,
  tabTranslate,
} from './fake-api';
import type { DashboardTabState } from './tab-state';

const mounted: TabInstance<DashboardTabState>[] = [];

interface Options {
  providers?: typeof disabledResponse;
  networks?: SpeedNetwork[];
  currentId?: string | null;
  historyCount?: number;
  publicIps?: (string | null)[];
  current?: SpeedTestStatus | null;
  state?: Partial<DashboardTabState>;
}

async function setup(options: Options = {}) {
  const api = new FakeApi();
  const settings = new FakeSettings();
  const plots: FakePlot[] = [];
  let providers = options.providers ?? disabledResponse.map((p) => ({ ...p }));
  api.handle('speed:providers', () => providers);
  api.handle('speed:consent', ({ provider }) => {
    providers = providers.map((p) => (p.id === provider ? { ...p, consented: true } : p));
  });
  api.handle('speed:test:start', () => ({ testId: 't1' }));
  api.handle('speed:test:current', () => options.current ?? null);
  api.handle('speed:live:subscribe', () => ({ subscriptionId: 'sub1', samples: [] }));
  api.handle('speed:history', () => {
    const data = history(options.historyCount ?? 3);
    return options.publicIps ? { ...data, publicIp: options.publicIps } : data;
  });
  api.handle('speed:export', () => ({ path: '/tmp/out.csv' }));
  api.handle('speed:scheduler:status', () => ({
    enabled: true,
    nextRunAt: 2_000_000_000_000,
    lastRunAt: null,
    lastSkip: { at: 1_900_000_000_000, reason: 'battery' },
  }));
  api.handle('speed:networks:list', () => ({
    networks: options.networks ?? [network('n1'), network('n2', { name: 'Office' })],
    currentId: options.currentId === undefined ? 'n1' : options.currentId,
  }));
  api.handle('speed:networks:update', ({ id }) => network(id));
  const stateChanges: number[] = [];
  const context: TabContext = {
    tabId: 'tab1',
    setTitle: () => undefined,
    setDirty: () => undefined,
    symbolsChanged: () => undefined,
    stateChanged: () => void stateChanges.push(1),
    services: unavailableWorkbenchServices({ settings }),
    t: tabTranslate,
  };
  const kind = createDashboardTabKind({
    createPlot: (_host, spec) => {
      const plot = new FakePlot(spec);
      plots.push(plot);
      return plot;
    },
    api: () => api,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const instance = kind.render(host, kind.create(options.state), context);
  mounted.push(instance);
  await flush();
  return { api, settings, plots, host, instance, stateChanges };
}

afterEach(() => {
  for (const instance of mounted.splice(0)) instance.dispose();
  document.body.replaceChildren();
});

const buttons = (root: ParentNode, label: string): HTMLButtonElement[] =>
  [...root.querySelectorAll('button')].filter((node) => node.textContent === label);
const click = (root: ParentNode, label: string): void => {
  const node = buttons(root, label)[0];
  if (!node) throw new Error(`No button ${label}`);
  node.click();
};
const select = (root: ParentNode, label: string): HTMLSelectElement => {
  const node = [...root.querySelectorAll('label')].find((item) => item.textContent === label);
  const control = node ? document.getElementById(node.getAttribute('for') ?? '') : null;
  if (!(control instanceof HTMLSelectElement)) throw new Error(`No select ${label}`);
  return control;
};
const input = (root: ParentNode, label: string): HTMLInputElement => {
  const node = [...root.querySelectorAll('label')].find((item) => item.textContent === label);
  const control =
    node?.querySelector('input') ?? document.getElementById(node?.getAttribute('for') ?? '');
  if (!(control instanceof HTMLInputElement)) throw new Error(`No input ${label}`);
  return control;
};
const choose = (control: HTMLSelectElement, value: string): void => {
  control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
};
const chart = (host: HTMLElement, kind: string): HTMLElement =>
  host.querySelector<HTMLElement>(`[data-chart="${kind}"]`)!;
const status = (overrides: Partial<SpeedTestStatus> = {}): SpeedTestStatus => ({
  testId: 't1',
  provider: 'cloudflare',
  trigger: 'manual',
  phase: 'download',
  progress: 0.4,
  downloadBps: 80e6,
  uploadBps: null,
  latencyMs: 12,
  ...overrides,
});

describe('dashboard tab: charts and history', () => {
  it('draws history and exposes the test hook attributes', async () => {
    const { host, plots, api } = await setup();
    expect(api.requests('speed:history')).toEqual([{ range: '7d', networkId: null }]);
    const history = chart(host, 'history');
    expect(history.dataset['points']).toBe('3');
    expect(history.dataset['range']).toBe('7d');
    expect(Number(history.dataset['renderedAt'])).toBeGreaterThan(0);
    const plot = plots.find((p) => p.spec.series.length === 3)!;
    expect(plot.data?.x).toHaveLength(3);
    expect(host.textContent).toContain('historySummary');
  });

  it('shows an empty state without a chart when there are no results', async () => {
    const { host } = await setup({ historyCount: 0 });
    expect(host.textContent).toContain('historyEmpty');
    expect(chart(host, 'history').hidden).toBe(true);
    expect(chart(host, 'history').dataset['points']).toBe('0');
  });

  it('reloads for a new range and keeps the range in state', async () => {
    const { host, api, instance, stateChanges } = await setup();
    click(host, 'range.30d');
    await flush();
    expect(api.requests('speed:history').at(-1)).toEqual({ range: '30d', networkId: null });
    expect(instance.serialize().range).toBe('30d');
    expect(chart(host, 'history').dataset['range']).toBe('30d');
    expect(stateChanges.length).toBeGreaterThan(0);
  });

  it('filters by network and marks the current one', async () => {
    const { host, api, instance } = await setup();
    const filter = select(host, 'networkFilterLabel');
    const labels = [...filter.options].map((option) => option.textContent);
    expect(labels).toEqual(['allNetworks', 'currentSuffix {"name":"HomeWifi"}', 'Office']);
    choose(filter, 'n2');
    await flush();
    expect(api.requests('speed:history').at(-1)).toEqual({ range: '7d', networkId: 'n2' });
    expect(instance.serialize().networkId).toBe('n2');
  });

  it('refreshes on results and network changes, and drops a vanished network', async () => {
    const { api, instance } = await setup({ state: { networkId: 'gone' } });
    expect(instance.serialize().networkId).toBeNull();
    const before = api.requests('speed:history').length;
    api.emit('speed:result', {
      result: {
        id: 9,
        startedAt: 1,
        provider: 'cloudflare',
        networkId: 'n1',
        trigger: 'manual',
        downloadBps: 1,
        uploadBps: 1,
        latencyMs: 1,
        jitterMs: 1,
        server: null,
        publicIp: null,
      },
    });
    await flush();
    expect(api.requests('speed:history').length).toBe(before + 1);
    api.emit('speed:networksChanged', {});
    await flush();
    expect(api.requests('speed:history').length).toBe(before + 2);
    expect(api.requests('speed:networks:list').length).toBe(2);
  });

  it('exports with the current query and shows the saved path, or nothing on cancel', async () => {
    const { host, api } = await setup();
    click(host, 'exportCsv');
    await flush();
    expect(api.requests('speed:export')).toEqual([{ range: '7d', networkId: null }]);
    expect(host.textContent).toContain('exportSaved {"path":"/tmp/out.csv"}');
    api.handle('speed:export', () => ({ path: null }));
    click(host, 'exportCsv');
    await flush();
    expect(host.textContent).not.toContain('exportSaved');
  });

  it('labels charts and provides a text summary', async () => {
    const { host } = await setup();
    const historyImg = chart(host, 'history').querySelector('[role="img"]');
    const liveImg = chart(host, 'live').querySelector('[role="img"]');
    expect(chart(host, 'history').getAttribute('role')).toBeNull();
    expect(historyImg?.getAttribute('aria-label')).toBe('historyChartLabel');
    expect(liveImg?.getAttribute('aria-label')).toBe('liveChartLabel');
    expect(host.querySelectorAll('.kd-speed-sr').length).toBe(2);
  });

  it('shows a visible live empty state until samples arrive', async () => {
    const { host, api } = await setup();
    expect(chart(host, 'live').hidden).toBe(true);
    expect(host.textContent).toContain('liveSummaryEmpty');
    api.emit('speed:live', { samples: [{ t: 1_000_000, rxBps: 4e6, txBps: 2e6 }] });
    expect(chart(host, 'live').hidden).toBe(false);
  });

  it('shows a top-level load error banner when initial loading fails', async () => {
    const api = new FakeApi();
    api.handle('speed:history', () => {
      throw new Error('db unavailable');
    });
    const kind = createDashboardTabKind({ createPlot: (_h, s) => new FakePlot(s), api: () => api });
    const host = document.createElement('div');
    document.body.append(host);
    const instance = kind.render(host, kind.create(), {
      tabId: 't',
      setTitle: () => undefined,
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices({ settings: new FakeSettings() }),
      t: tabTranslate,
    });
    mounted.push(instance);
    await flush();
    const banner = host.querySelector('.kd-banner');
    expect(banner?.getAttribute('role')).toBe('alert');
    expect(banner?.textContent).toBe('loadFailed');
    expect(banner?.hasAttribute('hidden')).toBe(false);
  });
});

describe('dashboard tab: live chart', () => {
  it('subscribes on mount, appends samples, keeps 5 minutes and unsubscribes on dispose', async () => {
    const { host, api, plots, instance } = await setup();
    expect(api.requests('speed:live:subscribe')).toHaveLength(1);
    const base = 1_000_000_000;
    const samples = Array.from({ length: 400 }, (_, i) => ({
      t: base + i * 1000,
      rxBps: 8e6,
      txBps: 1e6,
    }));
    api.emit('speed:live', { samples });
    const plot = plots.find((p) => p.spec.series.length === 2)!;
    expect(plot.data?.x).toHaveLength(301);
    expect(chart(host, 'live').dataset['points']).toBe('301');
    expect(host.textContent).toContain('liveSummary');
    instance.dispose();
    expect(api.requests('speed:live:unsubscribe')).toEqual([{ subscriptionId: 'sub1' }]);
    expect(api.listenerCount('speed:live')).toBe(0);
    expect(api.listenerCount('speed:test')).toBe(0);
    expect(plot.destroyed).toBe(true);
  });

  it('unsubscribes at once when disposed before the subscription arrived', async () => {
    const api = new FakeApi();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    api.handle('speed:live:subscribe', async () => {
      await gate;
      return { subscriptionId: 'late', samples: [] };
    });
    api.handle('speed:history', () => history(0));
    const kind = createDashboardTabKind({ createPlot: (_h, s) => new FakePlot(s), api: () => api });
    const instance = kind.render(document.createElement('div'), kind.create(), {
      tabId: 't',
      setTitle: () => undefined,
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices({ settings: new FakeSettings() }),
      t: tabTranslate,
    });
    instance.dispose();
    release();
    await flush();
    expect(api.requests('speed:live:unsubscribe')).toEqual([{ subscriptionId: 'late' }]);
  });

  it('defers drawing while the tab has no size but keeps the buffer', async () => {
    const { host, api, plots, instance } = await setup();
    const plot = plots.find((p) => p.spec.series.length === 2)!;
    instance.layout?.(0, 0);
    const calls = plot.setDataCalls;
    api.emit('speed:live', { samples: [{ t: 5_000_000, rxBps: 1e6, txBps: 1e6 }] });
    api.emit('speed:live', { samples: [{ t: 5_001_000, rxBps: 1e6, txBps: 1e6 }] });
    expect(plot.setDataCalls).toBe(calls);
    instance.layout?.(800, 600);
    expect(plot.setDataCalls).toBe(calls + 1);
    expect(plot.data?.x).toHaveLength(2);
    expect(chart(host, 'live').dataset['points']).toBe('2');
  });
});

describe('dashboard tab: running a test', () => {
  it('starts the chosen provider, shows progress and cancels', async () => {
    const { host, api } = await setup();
    click(host, 'runTest');
    await flush();
    expect(api.requests('speed:test:start')).toEqual([{ provider: 'cloudflare' }]);
    api.emit('speed:test', status());
    expect(host.textContent).toContain('phase.download');
    expect(host.querySelector('progress')?.value).toBe(0.4);
    expect(host.textContent).toContain('80.0 Mbps');
    expect(buttons(host, 'runTest')[0]?.disabled).toBe(true);
    click(host, 'cancelTest');
    await flush();
    expect(api.requests('speed:test:cancel')).toEqual([{ testId: 't1' }]);
    api.emit('speed:test', status({ phase: 'cancelled' }));
    expect(buttons(host, 'runTest')[0]?.disabled).toBe(false);
    expect(buttons(host, 'cancelTest')[0]?.hidden).toBe(true);
  });

  it('shows an error message from the test', async () => {
    const { host, api } = await setup();
    api.emit('speed:test', status({ phase: 'error', message: 'Server unreachable' }));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Server unreachable');
  });

  it('shows a generic message when starting is rejected', async () => {
    const { host, api } = await setup();
    api.handle('speed:test:start', () => {
      throw new Error('Error invoking remote method: internal detail');
    });
    click(host, 'runTest');
    await flush();
    expect(host.textContent).toContain('startFailed');
    expect(host.textContent).not.toContain('internal detail');
    expect(buttons(host, 'runTest')[0]?.disabled).toBe(false);
  });

  it('picks up a test that is already running', async () => {
    const { host } = await setup({ current: status({ phase: 'upload' }) });
    expect(host.textContent).toContain('phase.upload');
    expect(buttons(host, 'cancelTest')[0]?.hidden).toBe(false);
  });

  it('disables unavailable providers and explains LibreSpeed', async () => {
    const { host } = await setup();
    const picker = select(host, 'providerLabel');
    const options = [...picker.options];
    expect(options.find((o) => o.value === 'librespeed')?.disabled).toBe(true);
    expect(options.find((o) => o.value === 'librespeed')?.textContent).toContain(
      'providerNeedsUrlOption',
    );
    expect(host.textContent).toContain('providerNeedsUrl');
  });

  it('shows the scheduler status', async () => {
    const { host, api } = await setup();
    expect(host.textContent).toContain('scheduleNext');
    expect(host.textContent).toContain('"reason":"skip.battery"');
    expect(host.textContent).toContain(' · ');
    api.emit('speed:scheduler', {
      enabled: false,
      nextRunAt: null,
      lastRunAt: null,
      lastSkip: null,
    });
    expect(host.textContent).toContain('scheduleOff');
  });
});

describe('dashboard tab: privacy notice', () => {
  async function pickMlab() {
    const fixture = await setup();
    choose(select(fixture.host, 'providerLabel'), 'mlab');
    return fixture;
  }

  it('asks before the first test and cancels with Escape without starting', async () => {
    const { host, api } = await pickMlab();
    click(host, 'runTest');
    await flush();
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.textContent).toContain('consent.mlab');
    expect(dialog.contains(document.activeElement)).toBe(true);
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await flush();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(api.requests('speed:consent')).toEqual([]);
    expect(api.requests('speed:test:start')).toEqual([]);
  });

  it('cancels with the "use another provider" button', async () => {
    const { host, api } = await pickMlab();
    click(host, 'runTest');
    await flush();
    click(host, 'consentDecline');
    await flush();
    expect(api.requests('speed:consent')).toEqual([]);
    expect(api.requests('speed:test:start')).toEqual([]);
  });

  it('records consent on accept, then starts the test', async () => {
    const { host, api } = await pickMlab();
    click(host, 'runTest');
    await flush();
    click(host, 'consentAccept');
    await flush();
    expect(api.requests('speed:consent')).toEqual([{ provider: 'mlab' }]);
    expect(api.requests('speed:test:start')).toEqual([{ provider: 'mlab' }]);
  });

  it('keeps focus inside the dialog when tabbing', async () => {
    const { host } = await pickMlab();
    click(host, 'runTest');
    await flush();
    const accept = buttons(host, 'consentAccept')[0]!;
    const decline = buttons(host, 'consentDecline')[0]!;
    accept.focus();
    accept.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(decline);
    decline.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(accept);
  });

  it('does not ask again once consent exists', async () => {
    const { host, api } = await setup();
    click(host, 'runTest');
    await flush();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(api.requests('speed:test:start')).toHaveLength(1);
  });
});

describe('dashboard tab: settings', () => {
  it('shows current values and saves changes', async () => {
    const { host, settings } = await setup();
    const schedule = select(host, 'settingScheduleMinutes');
    expect(schedule.value).toBe('60');
    expect([...schedule.options].map((o) => o.value)).toEqual([
      '0',
      '15',
      '30',
      '60',
      '120',
      '240',
      '360',
      '720',
      '1440',
    ]);
    choose(schedule, '15');
    await flush();
    expect(settings.sets).toContainEqual(['speed.scheduleMinutes', 15]);
    const battery = input(host, 'settingSkipOnBattery');
    expect(battery.checked).toBe(true);
    battery.checked = false;
    battery.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(settings.sets).toContainEqual(['speed.skipOnBattery', false]);
    const startup = input(host, 'settingDashboardOnStartup');
    startup.checked = false;
    startup.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(settings.sets).toContainEqual(['speed.dashboardOnStartup', false]);
  });

  it('validates the LibreSpeed URL as http or https', async () => {
    const { host, settings, api } = await setup();
    const url = input(host, 'settingLibreSpeedUrl');
    expect(url.placeholder).toBe('libreSpeedUrlPlaceholder');
    expect(url.getAttribute('aria-describedby')).toBeTruthy();
    url.value = 'ftp://example.com';
    url.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(settings.sets).toEqual([]);
    expect(host.textContent).toContain('libreSpeedUrlInvalid');
    expect(url.getAttribute('aria-invalid')).toBe('true');
    const providerCalls = api.requests('speed:providers').length;
    url.value = 'https://speed.example.com';
    click(host, 'libreSpeedUrlSave');
    await flush();
    expect(settings.sets).toEqual([['speed.libreSpeedUrl', 'https://speed.example.com']]);
    expect(host.textContent).not.toContain('libreSpeedUrlInvalid');
    expect(url.hasAttribute('aria-invalid')).toBe(false);
    expect(api.requests('speed:providers').length).toBeGreaterThan(providerCalls);
  });

  it('asks for consent when the scheduled provider has none, and reverts on decline', async () => {
    const { host, settings } = await setup();
    const provider = select(host, 'settingProvider');
    choose(provider, 'mlab');
    await flush();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    click(host, 'consentDecline');
    await flush();
    expect(settings.sets).toEqual([]);
    expect(provider.value).toBe('cloudflare');
    choose(provider, 'mlab');
    await flush();
    click(host, 'consentAccept');
    await flush();
    expect(settings.sets).toEqual([['speed.provider', 'mlab']]);
  });
});

describe('dashboard tab: network panel', () => {
  async function selectNetwork(id = 'n1') {
    const fixture = await setup();
    choose(select(fixture.host, 'networkFilterLabel'), id);
    await flush();
    return fixture;
  }

  it('shows a hint while all networks are selected', async () => {
    const { host } = await setup();
    expect(host.textContent).toContain('networkPanelHint');
  });

  it('renames a network and rejects an empty name', async () => {
    const { host, api } = await selectNetwork('n1');
    const name = input(host, 'networkName');
    expect(name.value).toBe('HomeWifi');
    name.value = '   ';
    click(host, 'networkSave');
    await flush();
    expect(host.textContent).toContain('networkNameEmpty');
    expect(api.requests('speed:networks:update')).toEqual([]);
    name.value = ' Home ';
    click(host, 'networkSave');
    await flush();
    expect(api.requests('speed:networks:update')).toEqual([{ id: 'n1', name: 'Home' }]);
  });

  it('resets the name only when there is one', async () => {
    const { host, api } = await selectNetwork('n1');
    expect(buttons(host, 'networkReset')[0]?.disabled).toBe(true);
    choose(select(host, 'networkFilterLabel'), 'n2');
    await flush();
    click(host, 'networkReset');
    await flush();
    expect(api.requests('speed:networks:update')).toEqual([{ id: 'n2', name: null }]);
  });

  it('changes the metered mode and shows what auto detected', async () => {
    const { host, api } = await selectNetwork('n1');
    expect(host.textContent).toContain('"value":"detected.no"');
    choose(select(host, 'meteredLabel'), 'yes');
    await flush();
    expect(api.requests('speed:networks:update')).toEqual([{ id: 'n1', metered: 'yes' }]);
  });

  it('merges only after confirmation, then selects the target', async () => {
    const { host, api, instance } = await selectNetwork('n1');
    choose(select(host, 'mergeLabel'), 'n2');
    click(host, 'mergeButton');
    await flush();
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('mergeDetail');
    click(host, 'cancel');
    await flush();
    expect(api.requests('speed:networks:merge')).toEqual([]);
    click(host, 'mergeButton');
    await flush();
    click(host, 'mergeConfirm');
    await flush();
    expect(api.requests('speed:networks:merge')).toEqual([{ from: 'n1', into: 'n2' }]);
    expect(instance.serialize().networkId).toBe('n2');
  });

  it('preserves focus across network updates', async () => {
    const { host } = await selectNetwork('n1');
    const metered = select(host, 'meteredLabel');
    metered.focus();
    choose(metered, 'yes');
    await flush();
    expect(document.activeElement).toBe(select(host, 'meteredLabel'));
  });

  it('says so when there is nothing to merge into', async () => {
    const { host } = await setup({ networks: [network('n1')] });
    choose(select(host, 'networkFilterLabel'), 'n1');
    await flush();
    expect(host.textContent).toContain('mergeNone');
  });
});

describe('dashboard tab: public IP', () => {
  const shown = (host: HTMLElement): string | null | undefined =>
    [...host.querySelectorAll('dt')].find((node) => node.textContent === 'publicIp')
      ?.nextElementSibling?.textContent;

  it('shows the address of the newest stored result, or n/a', async () => {
    const first = await setup({ publicIps: ['203.0.113.1', null, '2001:db8::1'] });
    expect(shown(first.host)).toBe('2001:db8::1');
    const second = await setup({ publicIps: ['203.0.113.1', null, null] });
    expect(shown(second.host)).toBe(tabTranslate('speed:notMeasured'));
  });

  it('shows the address of a finished test by its result id', async () => {
    const { host, api } = await setup({ publicIps: [null, '198.51.100.2', null] });
    api.emit('speed:test', status({ phase: 'done', progress: 1, resultId: 2 }));
    await flush();
    expect(shown(host)).toBe('198.51.100.2');
  });

  it('saves the switch and follows changes made elsewhere', async () => {
    const { host, settings } = await setup();
    const box = input(host, 'recordPublicIp');
    expect(box.checked).toBe(false);
    const hintId = box.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(hintId)?.textContent).toBe(
      tabTranslate('speed:recordPublicIpHint'),
    );
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(settings.sets).toContainEqual(['speed.recordPublicIp', true]);
    await settings.set('speed.recordPublicIp', false);
    expect(box.checked).toBe(false);
  });

  it('reverts the switch and says so when saving fails', async () => {
    const { host, settings } = await setup();
    settings.set = () => Promise.reject(new Error('disk full'));
    const box = input(host, 'recordPublicIp');
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(box.checked).toBe(false);
    expect(host.textContent).toContain(tabTranslate('speed:settingsFailed'));
  });
});
