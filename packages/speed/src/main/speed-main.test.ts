import { afterEach, describe, expect, it } from 'vitest';
import { LIVE_PROBE_INTERVAL_MS } from './speed-main';
import { flush, Harness } from './test-support';

const MIN = 60_000;
let harness: Harness | null = null;

const setup = async (settings: Record<string, unknown> = {}): Promise<Harness> => {
  const h = new Harness();
  for (const [key, value] of Object.entries(settings)) h.settings.values.set(key, value);
  harness = h;
  await h.start();
  return h;
};

afterEach(async () => {
  await harness?.dispose();
  harness = null;
});

describe('providers and consent', () => {
  it('lists consent and availability, and remembers consent', async () => {
    const h = await setup();
    expect(await h.invoke('speed:providers', undefined)).toEqual([
      { id: 'cloudflare', consented: false, available: true },
      { id: 'mlab', consented: false, available: true },
      { id: 'librespeed', consented: false, available: false },
    ]);
    await h.invoke('speed:consent', { provider: 'mlab' });
    h.settings.set('speed.libreSpeedUrl', 'https://speed.example.test');
    const providers = await h.invoke('speed:providers', undefined);
    expect(providers[1]).toMatchObject({ consented: true });
    expect(providers[2]).toMatchObject({ available: true });
  });
});

describe('manual tests', () => {
  it('rejects without consent, when unavailable and while a test runs', async () => {
    const h = await setup();
    await expect(h.invoke('speed:test:start', { provider: 'cloudflare' })).rejects.toThrow();
    await h.invoke('speed:consent', { provider: 'librespeed' });
    await expect(h.invoke('speed:test:start', { provider: 'librespeed' })).rejects.toThrow();
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await expect(h.invoke('speed:test:start', { provider: 'cloudflare' })).rejects.toThrow(
      'already running',
    );
    expect(h.runnersCreated).toBe(1);
  });

  it('reports progress to every window, then stores the result', async () => {
    const h = await setup();
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    const { testId } = await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    h.runner.progress({
      phase: 'download',
      progress: 0.4,
      downloadBps: 1e8,
      uploadBps: null,
      latencyMs: 10,
    });
    h.runner.progress({
      phase: 'upload',
      progress: 0.7,
      downloadBps: null,
      uploadBps: 2e7,
      latencyMs: null,
    });
    expect(await h.invoke('speed:test:current', undefined)).toMatchObject({
      testId,
      phase: 'upload',
      downloadBps: 1e8,
      uploadBps: 2e7,
      latencyMs: 10,
    });
    h.runner.finish();
    await flush();

    const statuses = h.eventsOn('speed:test', 2);
    expect(statuses.map((status) => status.phase)).toEqual([
      'starting',
      'download',
      'upload',
      'done',
    ]);
    const done = statuses.at(-1);
    const results = h.eventsOn('speed:result', 1);
    expect(results).toHaveLength(1);
    const result = results[0]!.result;
    expect(done?.resultId).toBe(result.id);
    expect(h.eventsOn('speed:result', 2)).toHaveLength(1);
    expect(await h.invoke('speed:test:current', undefined)).toBeNull();

    const history = await h.invoke('speed:history', { range: '24h', networkId: null });
    expect(history.id).toEqual([result.id]);
    expect(history.trigger).toEqual(['manual']);
    const { networks, currentId } = await h.invoke('speed:networks:list', undefined);
    expect(history.networkId).toEqual([currentId]);
    expect(currentId).toMatch(/^[0-9a-f]{64}$/);
    expect(networks).toEqual([expect.objectContaining({ id: currentId, detectedLabel: 'Home' })]);
  });

  it('cancels through the abort signal', async () => {
    const h = await setup();
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    const { testId } = await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    await h.invoke('speed:test:cancel', { testId: 'other' });
    await h.invoke('speed:test:cancel', { testId });
    await flush();
    expect(h.eventsOn('speed:test', 1).at(-1)?.phase).toBe('cancelled');
    expect(await h.invoke('speed:test:current', undefined)).toBeNull();
  });

  it('passes the runner message on an error and stores nothing', async () => {
    const h = await setup();
    await h.invoke('speed:consent', { provider: 'mlab' });
    await h.invoke('speed:test:start', { provider: 'mlab' });
    await flush();
    h.runner.fail('The test server did not answer.');
    await flush();
    expect(h.eventsOn('speed:test', 1).at(-1)).toMatchObject({
      phase: 'error',
      message: 'The test server did not answer.',
    });
    expect((await h.invoke('speed:history', { range: '24h', networkId: null })).id).toEqual([]);
  });

  it('sends the LibreSpeed URL to the runner and files offline results under unknown', async () => {
    const h = await setup({ 'speed.libreSpeedUrl': 'https://speed.example.test' });
    h.netHost.answer = null;
    await h.invoke('speed:consent', { provider: 'librespeed' });
    await h.invoke('speed:test:start', { provider: 'librespeed' });
    await flush();
    expect(h.runner.specs[0]).toMatchObject({ libreSpeedUrl: 'https://speed.example.test' });
    h.runner.finish();
    await flush();
    const { networks } = await h.invoke('speed:networks:list', undefined);
    expect(networks.map((network) => network.id)).toContain('unknown');
  });

  it('stores no public IP while the setting is off, whatever the runner says', async () => {
    const h = await setup();
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    expect(h.runner.specs[0]?.recordPublicIp).toBeUndefined();
    h.runner.finish({ publicIp: '203.0.113.7' });
    await flush();
    expect(h.eventsOn('speed:result', 1)[0]?.result.publicIp).toBeNull();
    const history = await h.invoke('speed:history', { range: '24h', networkId: null });
    expect(history.publicIp).toEqual([null]);
  });

  it('stores a valid public IP when the setting is on', async () => {
    const h = await setup({ 'speed.recordPublicIp': true });
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    expect(h.runner.specs[0]).toMatchObject({ recordPublicIp: true });
    h.runner.finish({ publicIp: '2001:db8::1' });
    await flush();
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    h.runner.finish({ publicIp: '999.1.1.1' });
    await flush();
    const history = await h.invoke('speed:history', { range: '24h', networkId: null });
    expect(history.publicIp).toEqual(['2001:db8::1', null]);
    const csv = await h.invoke('speed:export', { range: '24h', networkId: null });
    expect(csv.path).toBe('/tmp/out.csv');
    expect(h.written.get('/tmp/out.csv')?.split('\r\n')[1]).toMatch(/,Accra,2001:db8::1$/);
  });
});

describe('live samples', () => {
  it('samples while subscribed and sends only to subscribed windows', async () => {
    const h = await setup();
    const { subscriptionId } = await h.invoke('speed:live:subscribe', undefined, 1);
    expect(h.netHost.sampling).toBe(true);
    h.netHost.onSamples([{ t: h.clock.time, rxBps: 10, txBps: 5 }]);
    expect(h.eventsOn('speed:live', 1)).toHaveLength(1);
    expect(h.eventsOn('speed:live', 2)).toHaveLength(0);

    const again = await h.invoke('speed:live:subscribe', undefined, 2);
    expect(again.samples).toHaveLength(1);
    await h.invoke('speed:live:unsubscribe', { subscriptionId });
    expect(h.netHost.sampling).toBe(true);
    h.closeWindow(2);
    expect(h.netHost.sampling).toBe(false);
  });

  it('probes the network every few minutes while subscribed', async () => {
    const h = await setup();
    await h.invoke('speed:live:subscribe', undefined, 1);
    await flush();
    const before = h.netHost.probes;
    await h.clock.advance(2 * LIVE_PROBE_INTERVAL_MS);
    expect(h.netHost.probes).toBe(before + 2);
    h.closeWindow(1);
    await h.clock.advance(2 * LIVE_PROBE_INTERVAL_MS);
    expect(h.netHost.probes).toBe(before + 2);
  });
});

describe('networks', () => {
  it('announces a new current network, renames and merges', async () => {
    const h = await setup();
    expect(h.eventsOn('speed:networksChanged', 1)).toHaveLength(1);
    const first = (await h.invoke('speed:networks:list', undefined)).currentId!;

    h.netHost.answer = {
      ...(h.netHost.answer as object),
      gatewayMac: '2a:10:4f:0a:0b:99',
    } as never;
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    h.runner.finish();
    await flush();
    const second = (await h.invoke('speed:networks:list', undefined)).currentId!;
    expect(second).not.toBe(first);

    const renamed = await h.invoke('speed:networks:update', { id: second, name: 'Office' });
    expect(renamed.name).toBe('Office');
    await expect(h.invoke('speed:networks:update', { id: 'nope', name: 'x' })).rejects.toThrow();
    await expect(h.invoke('speed:networks:merge', { from: first, into: first })).rejects.toThrow();
    await expect(h.invoke('speed:networks:merge', { from: 'nope', into: first })).rejects.toThrow();

    await h.invoke('speed:networks:merge', { from: second, into: first });
    const history = await h.invoke('speed:history', { range: '24h', networkId: first });
    expect(history.id).toHaveLength(1);
    const ids = (await h.invoke('speed:networks:list', undefined)).networks.map((n) => n.id);
    expect(ids).toEqual([first]);
  });
});

describe('scheduler', () => {
  const MAC_ANSWER = {
    kind: 'wifi',
    interfaceName: 'en0',
    gatewayMac: '2a:10:4f:0a:0b:01',
    gatewayIp: '172.20.10.1',
    ssid: null,
    metered: true,
    vpn: false,
  } as const;

  it('skips on battery, without consent, on metered networks and offline, then runs', async () => {
    const h = await setup({ 'speed.scheduleMinutes': 15 });
    h.battery = true;
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('battery');

    h.battery = false;
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('no-consent');

    await h.invoke('speed:consent', { provider: 'cloudflare' });
    h.netHost.answer = MAC_ANSWER;
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('metered');

    h.netHost.answer = null;
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('offline');

    h.netHost.answer = { ...MAC_ANSWER, metered: null };
    await h.clock.advance(15 * MIN);
    const status = await h.invoke('speed:scheduler:status', undefined);
    expect(status.lastRunAt).toBe(h.clock.time);
    expect(h.eventsOn('speed:test', 1)[0]).toMatchObject({ trigger: 'scheduled' });
  });

  it('honors a network marked not metered, and busy and unavailable providers', async () => {
    const h = await setup({ 'speed.scheduleMinutes': 15, 'speed.provider': 'librespeed' });
    await h.invoke('speed:consent', { provider: 'librespeed' });
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('unavailable');

    h.settings.set('speed.provider', 'cloudflare');
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    h.netHost.answer = MAC_ANSWER;
    await flush();
    const { currentId } = await h.invoke('speed:networks:list', undefined);
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('metered');
    await h.invoke('speed:networks:update', { id: currentId!, metered: 'no' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await h.clock.advance(15 * MIN);
    expect(h.eventsOn('speed:scheduler', 1).at(-1)?.lastSkip?.reason).toBe('busy');
  });

  it('reschedules when the interval setting changes', async () => {
    const h = await setup({ 'speed.scheduleMinutes': 60 });
    await h.clock.advance(10 * MIN);
    h.settings.set('speed.scheduleMinutes', 0);
    expect((await h.invoke('speed:scheduler:status', undefined)).enabled).toBe(false);
    h.settings.set('speed.scheduleMinutes', 30);
    expect((await h.invoke('speed:scheduler:status', undefined)).nextRunAt).toBe(
      h.clock.time + 30 * MIN,
    );
  });
});

describe('export and startup', () => {
  it('writes the CSV to the chosen path and returns null when cancelled', async () => {
    const h = await setup();
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    h.runner.finish();
    await flush();
    expect(await h.invoke('speed:export', { range: '7d', networkId: null })).toEqual({
      path: '/tmp/out.csv',
    });
    const csv = h.written.get('/tmp/out.csv') ?? '';
    expect(csv.split('\r\n')[1]).toMatch(
      /^\d{4}-\d\d-\d\dT.*Z,cloudflare,Home,[0-9a-f]{64},manual,250,40,12,1.5,Accra,$/,
    );
    expect(csv).not.toContain('2a:10:4f');
    h.savePath = null;
    expect(await h.invoke('speed:export', { range: '7d', networkId: null })).toEqual({
      path: null,
    });
  });

  it('opens the dashboard only on the first startup call', async () => {
    const h = await setup();
    expect(await h.invoke('speed:startup', undefined)).toEqual({ openDashboard: true });
    expect(await h.invoke('speed:startup', undefined, 2)).toEqual({ openDashboard: false });
    const off = new Harness();
    off.settings.values.set('speed.dashboardOnStartup', false);
    expect(await off.invoke('speed:startup', undefined)).toEqual({ openDashboard: false });
    await off.dispose();
  });

  it('prunes a year-old result at startup and stops everything at shutdown', async () => {
    const h = new Harness();
    harness = h;
    h.database.db
      .prepare(
        "INSERT INTO speed_results (started_at, provider, network_id, trigger) VALUES (?, 'cloudflare', 'unknown', 'manual')",
      )
      .run(h.clock.time - 400 * 24 * 60 * MIN);
    await h.start();
    const count = () => h.database.db.prepare('SELECT COUNT(*) AS n FROM speed_results').get();
    expect(count()).toEqual({ n: 0 });
    await h.invoke('speed:consent', { provider: 'cloudflare' });
    await h.invoke('speed:test:start', { provider: 'cloudflare' });
    await flush();
    await h.main.shutdown();
    expect(h.runner.disposed).toBe(true);
    expect(h.netHost.stopped).toBe(true);
    expect(h.clock.pending).toBe(0);
  });
});
