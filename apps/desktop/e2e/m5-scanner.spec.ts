import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { appDir, wcagTags } from './fixtures';
import { assertLayoutIntegrity } from './layout-checks';

/**
 * M5 scanner on loopback: the tab scans 127.0.0.1 for two listening ports and
 * one closed port, shows the host with exactly the open ports, saves the scan,
 * and passes axe. Main's guardrails are checked through IPC: a public target
 * is declined without drawing a dialog (BOAFODESK_E2E_CONFIRM=no), and a full
 * port scan of a /24 is refused. The Docker test in CI covers a real network.
 */

interface BoafodeskWindow {
  boafodesk: {
    invoke(channel: string, request?: unknown): Promise<unknown>;
    windowId: number;
  };
}

let root: string;
let servers: Server[] = [];

function listen(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.end());
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function portOf(server: Server): number {
  return (server.address() as AddressInfo).port;
}

function invoke(page: Page, channel: string, request?: unknown): Promise<unknown> {
  return page.evaluate(
    ({ channel: name, request: body }) =>
      (window as unknown as BoafodeskWindow).boafodesk.invoke(name, body),
    { channel, request },
  );
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${join(root, 'user-data')}`],
    cwd: appDir,
    env: {
      ...process.env,
      BOAFODESK_E2E: '1',
      BOAFODESK_E2E_CONFIRM: 'no',
      BOAFODESK_NO_GLASS: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/**
 * Opens a scanner tab in the page's window. A window cannot send a tab to
 * itself, so a helper window sends it over and closes.
 */
async function openScanner(app: ElectronApplication, page: Page): Promise<void> {
  const target = await page.evaluate(
    () => (window as unknown as BoafodeskWindow).boafodesk.windowId,
  );
  const helperPromise = app.waitForEvent('window');
  await invoke(page, 'window:create', {});
  const helper = await helperPromise;
  await helper.waitForLoadState('domcontentloaded');
  await helper.evaluate(async (targetWindowId) => {
    await (window as unknown as BoafodeskWindow).boafodesk.invoke('tab:transfer', {
      tab: { id: crypto.randomUUID(), kind: 'scanner', title: 'IP Scanner', state: {} },
      targetWindowId,
    });
  }, target);
  await helper.close();
  await expect(page.locator('[data-tab-kind="scanner"]')).toBeVisible();
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m5-'));
  servers = [await listen(), await listen()];
});

test.afterEach(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('scans loopback, shows the open ports, saves the scan and passes axe', async () => {
  test.setTimeout(90_000);
  const closed = await listen();
  const closedPort = portOf(closed);
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const open = servers.map(portOf).sort((a, b) => a - b);

  const { app, page } = await launch();
  try {
    await openScanner(app, page);
    const tab = page.locator('[data-tab-kind="scanner"]');
    await tab.getByLabel('Target', { exact: true }).fill('127.0.0.1');
    await tab.getByLabel('Ports to check').selectOption({ label: 'Custom ports' });
    await tab.getByLabel('Custom ports', { exact: true }).fill(`${open.join(', ')}, ${closedPort}`);
    await tab.getByLabel('Resolve names').uncheck();
    const start = tab.getByRole('button', { name: 'Start scan' });
    await expect(start).toBeEnabled();
    await start.click();

    await expect(tab.getByText('Done', { exact: true })).toBeVisible({ timeout: 60_000 });
    const row = tab.getByRole('row').filter({ hasText: '127.0.0.1' });
    await expect(row).toHaveCount(1);
    for (const port of open) await expect(row).toContainText(String(port));
    await expect(row).not.toContainText(String(closedPort));

    const current = (await invoke(page, 'scanner:current')) as {
      hosts: { ip: string; openPorts: { port: number }[] | null }[];
    };
    const host = current.hosts.find((entry) => entry.ip === '127.0.0.1');
    expect(host?.openPorts?.map((entry) => entry.port)).toEqual(open);

    await tab.getByRole('button', { name: 'Save scan' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Loopback');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(tab.getByText(/^Loopback: 1 hosts?/)).toBeVisible();
    const saved = (await invoke(page, 'scanner:saved:list')) as { name: string }[];
    expect(saved.map((entry) => entry.name)).toEqual(['Loopback']);

    await assertLayoutIntegrity(page, { scopeSelector: '[data-tab-kind="scanner"]' });

    const axe = await new AxeBuilder({ page })
      .include('[data-tab-kind="scanner"]')
      .withTags(wcagTags)
      .setLegacyMode(true)
      .analyze();
    expect(axe.violations.map((violation) => violation.id)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('main declines a public target and refuses a full scan of a /24', async () => {
  const { app, page } = await launch();
  try {
    const check = (await invoke(page, 'scanner:targets:check', { target: '8.8.8.8' })) as {
      scope: string;
    };
    expect(check.scope).toBe('public');
    const declined = await invoke(page, 'scanner:start', {
      target: '8.8.8.8',
      ports: { kind: 'none' },
      resolveNames: false,
    });
    expect(declined).toBeNull();

    await expect(
      invoke(page, 'scanner:start', {
        target: '127.0.0.0/24',
        ports: { kind: 'full' },
        resolveNames: false,
      }),
    ).rejects.toThrow();

    await expect(
      invoke(page, 'scanner:wake', { mac: '02:00:00:00:00:01', broadcast: '8.8.8.255' }),
    ).rejects.toThrow();
  } finally {
    await app.close();
  }
});
