import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import tls from 'node:tls';
import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { appDir, wcagTags } from './fixtures';
import { assertLayoutIntegrity } from './layout-checks';

/**
 * M5.11 network tools on loopback: ping 127.0.0.1 three times, check two
 * listening ports and a closed one, read a TLS certificate signed by the test
 * root (passed in through BOAFODESK_E2E_TLS_CA), and calculate a subnet. Each
 * page passes axe, and the inputs come back after a restart. Traceroute and
 * DNS run against the Docker network in the acceptance job.
 */

interface BoafodeskWindow {
  boafodesk: {
    invoke(channel: string, request?: unknown): Promise<unknown>;
    windowId: number;
  };
}

const tlsDir = resolve(appDir, '../../packages/netscan/src/host/tools/fixtures/tls');
const pem = (name: string): string => readFileSync(join(tlsDir, name), 'utf8');

let root: string;
let servers: Server[] = [];

function listen(): Promise<Server> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((socket) => socket.end());
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePromise(server));
  });
}

function listenTls(): Promise<Server> {
  return new Promise((resolvePromise, reject) => {
    const server = tls.createServer({ key: pem('leaf-key.pem'), cert: pem('leaf.pem') }, (socket) =>
      socket.end(),
    );
    server.on('tlsClientError', () => undefined);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePromise(server));
  });
}

const portOf = (server: Server): number => (server.address() as AddressInfo).port;
const close = (server: Server): Promise<void> =>
  new Promise((resolvePromise) => server.close(() => resolvePromise()));

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${join(root, 'user-data')}`],
    cwd: appDir,
    env: {
      ...process.env,
      BOAFODESK_E2E: '1',
      BOAFODESK_E2E_TLS_CA: join(tlsDir, 'root.pem'),
      BOAFODESK_NO_GLASS: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/**
 * Opens a network tools tab in the page's window. A window cannot send a tab
 * to itself, so a helper window sends it over and closes.
 */
async function openNetTools(app: ElectronApplication, page: Page): Promise<Locator> {
  const target = await page.evaluate(
    () => (window as unknown as BoafodeskWindow).boafodesk.windowId,
  );
  const helperPromise = app.waitForEvent('window');
  await page.evaluate(() =>
    (window as unknown as BoafodeskWindow).boafodesk.invoke('window:create', {}),
  );
  const helper = await helperPromise;
  await helper.waitForLoadState('domcontentloaded');
  await helper.evaluate(async (targetWindowId) => {
    await (window as unknown as BoafodeskWindow).boafodesk.invoke('tab:transfer', {
      tab: { id: crypto.randomUUID(), kind: 'net-tools', title: 'Network Tools', state: {} },
      targetWindowId,
    });
  }, target);
  await helper.close();
  const tab = page.locator('[data-tab-kind="net-tools"]');
  await expect(tab).toBeVisible();
  return tab;
}

/** Shows a page of the tab and returns it. */
async function showPage(tab: Locator, name: string, id: string): Promise<Locator> {
  await tab.getByRole('tab', { name }).click();
  const section = tab.locator(`[data-page="${id}"]`);
  await expect(section).toBeVisible();
  return section;
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page })
    .include('[data-tab-kind="net-tools"]')
    .withTags(wcagTags)
    .setLegacyMode(true)
    .analyze();
  expect(axe.violations.map((violation) => violation.id)).toEqual([]);
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m5.11-'));
  servers = [];
});

test.afterEach(async () => {
  await Promise.all(servers.map(close));
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('pings, checks ports, reads a certificate, calculates a subnet and passes axe', async () => {
  test.setTimeout(120_000);
  const open = [await listen(), await listen()];
  const closed = await listen();
  const closedPort = portOf(closed);
  await close(closed);
  const secure = await listenTls();
  servers = [...open, secure];
  const openPorts = open.map(portOf).sort((a, b) => a - b);

  const { app, page } = await launch();
  try {
    const tab = await openNetTools(app, page);

    // Ping: three echoes at most one a second.
    const ping = await showPage(tab, 'Ping', 'ping');
    await ping.getByLabel('Host or address').fill('127.0.0.1');
    await ping.getByLabel('Echoes to send').fill('3');
    const started = Date.now();
    await ping.getByRole('button', { name: 'Ping', exact: true }).click();
    await expect(ping.getByText('Finished.')).toBeVisible({ timeout: 30_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
    await expect(ping.locator('.kd-nettools-stats')).toContainText('Sent 3, received 3, loss 0%');
    await expectNoAxeViolations(page);

    // Port check: the two listening ports are open, the freed one is closed.
    const ports = await showPage(tab, 'Port check', 'ports');
    await ports.getByLabel('Host or address').fill('127.0.0.1');
    await ports.getByLabel('Ports', { exact: true }).fill([...openPorts, closedPort].join(', '));
    await ports.getByRole('button', { name: 'Check ports' }).click();
    await expect(ports.getByText('Finished.')).toBeVisible({ timeout: 30_000 });
    for (const port of openPorts) {
      await expect(ports.getByRole('row').filter({ hasText: String(port) })).toContainText('Open');
    }
    await expect(ports.getByRole('row').filter({ hasText: String(closedPort) })).toContainText(
      'Closed',
    );
    await expectNoAxeViolations(page);

    // TLS: the leaf chains to the test root and names localhost.
    const certificate = await showPage(tab, 'TLS certificate', 'tls');
    await certificate.getByLabel('Host or address').fill('127.0.0.1');
    await certificate.getByLabel('Port', { exact: true }).fill(String(portOf(secure)));
    await certificate.getByLabel('Server name (optional)').fill('localhost');
    await certificate.getByRole('button', { name: 'Get certificate' }).click();
    await expect(certificate.getByText('Finished.')).toBeVisible({ timeout: 30_000 });
    const overview = certificate.getByRole('table').first();
    await expect(overview.getByRole('row').filter({ hasText: 'Trusted' })).toContainText('Yes');
    await expect(overview.getByRole('row').filter({ hasText: 'Name matches' })).toContainText(
      'Yes',
    );
    await expect(certificate.getByText('CN=Boafodesk Test Root').first()).toBeVisible();
    await expectNoAxeViolations(page);

    // Subnet calculator, in the renderer.
    const subnet = await showPage(tab, 'Subnet calculator', 'subnet');
    await subnet.getByLabel('Address and prefix or mask').fill('192.168.1.10/24');
    await subnet.getByRole('button', { name: 'Calculate' }).click();
    const pairs = subnet.getByRole('table').first();
    await expect(pairs.getByRole('row').filter({ hasText: 'Network' })).toContainText(
      '192.168.1.0',
    );
    await expect(pairs.getByRole('row').filter({ hasText: 'Broadcast' })).toContainText(
      '192.168.1.255',
    );
    await expect(pairs.getByRole('row').filter({ hasText: 'Usable addresses' })).toContainText(
      '254',
    );
    await expectNoAxeViolations(page);

    await assertLayoutIntegrity(page, { scopeSelector: '[data-tab-kind="net-tools"]' });
  } finally {
    await app.close();
  }

  // The inputs come back after a restart; the results do not.
  const again = await launch();
  try {
    const tab = again.page.locator('[data-tab-kind="net-tools"]');
    await expect(tab).toBeVisible({ timeout: 30_000 });
    const subnet = tab.locator('[data-page="subnet"]');
    await expect(subnet).toBeVisible();
    await expect(subnet.getByLabel('Address and prefix or mask')).toHaveValue('192.168.1.10/24');
    await expect(subnet.getByRole('table')).toHaveCount(0);
    const ping = await showPage(tab, 'Ping', 'ping');
    await expect(ping.getByLabel('Host or address')).toHaveValue('127.0.0.1');
    await expect(ping.getByLabel('Echoes to send')).toHaveValue('3');
    await expect(ping.locator('.kd-nettools-stats')).toHaveCount(0);
  } finally {
    await again.app.close();
  }
});

test('main refuses more than 100 ports and finds ping', async () => {
  const { app, page } = await launch();
  const invoke = (channel: string, request?: unknown): Promise<unknown> =>
    page.evaluate(
      ({ channel: name, request: body }) =>
        (window as unknown as BoafodeskWindow).boafodesk.invoke(name, body),
      { channel, request },
    );
  try {
    await expect(
      invoke('nettools:start', {
        runId: 'e2e-ports-0001',
        job: { tool: 'ports', target: '127.0.0.1', family: 'auto', ports: '1-101' },
      }),
    ).rejects.toThrow(/at most 100 ports/);
    const capabilities = (await invoke('nettools:capabilities')) as { ping: boolean };
    expect(capabilities.ping).toBe(true);
  } finally {
    await app.close();
  }
});
