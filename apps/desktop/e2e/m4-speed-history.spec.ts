import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { wcagTags } from './fixtures';

/**
 * M4 acceptance: one year of synthetic history (9,000 results) renders each
 * history view in under 500 ms, the dashboard opens as the first tab, and the
 * dashboard passes axe.
 *
 * The app creates its database on the first run. The test then writes the
 * results straight into it, with Electron running as Node so better-sqlite3
 * loads the binary built for Electron, and starts the app again.
 */

const appDir = resolve(__dirname, '..');
const RESULTS = 9_000;
const BUDGET_MS = 500;
const NETWORK_ID = 'e2e-network-1';

let root: string;
let home: string;
let userData: string;

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m4-'));
  home = join(root, 'home');
  userData = join(root, 'user-data');
  for (const dir of [home, userData]) mkdirSync(dir);
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('toolbar', { name: 'Workbench' })).toBeVisible();
  return { app, page };
}

const SEED_SCRIPT = `
const Database = require('better-sqlite3');
const [file, count, networkId] = process.argv.slice(1);
const db = new Database(file);
const now = Date.now();
const span = 364 * 24 * 3600 * 1000;
db.prepare("INSERT INTO speed_networks (id, kind, name, detected_label, metered, detected_metered, last_seen_at) VALUES (?, 'wifi', NULL, 'E2E Wi-Fi', 'auto', 0, ?)").run(networkId, now);
const insert = db.prepare("INSERT INTO speed_results (started_at, provider, network_id, trigger, download_bps, upload_bps, latency_ms, jitter_ms, server) VALUES (?, 'cloudflare', ?, 'scheduled', ?, ?, ?, ?, 'e2e')");
db.transaction(() => {
  for (let i = 0; i < Number(count); i++) {
    const wave = Math.sin(i / 50);
    insert.run(now - span + Math.floor((span * i) / Number(count)), networkId,
      80e6 + 20e6 * wave, 20e6 + 5e6 * wave, 15 + 5 * wave, 2 + wave);
  }
})();
db.close();
`;

/** Writes the synthetic results with Electron running as Node. */
function seedHistory(electronPath: string): void {
  execFileSync(
    electronPath,
    ['-e', SEED_SCRIPT, join(userData, 'boafodesk.db'), String(RESULTS), NETWORK_ID],
    { cwd: appDir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' },
  );
}

/** Clicks a range button and returns the time until the chart drew that range. */
async function timeRange(dashboard: Locator, label: string, range: string): Promise<number> {
  const button = await dashboard
    .getByRole('group', { name: 'Time range' })
    .getByRole('button', { name: label, exact: true })
    .elementHandle();
  const host = await dashboard.locator('[data-chart="history"]').elementHandle();
  if (!button || !host) throw new Error('History chart or range button not found');
  return host.evaluate(
    (chart, { button, range }) =>
      new Promise<number>((resolvePromise) => {
        const before = chart.dataset['renderedAt'];
        const started = Date.now();
        const observer = new MutationObserver(() => {
          if (chart.dataset['range'] !== range || chart.dataset['renderedAt'] === before) return;
          observer.disconnect();
          resolvePromise(Number(chart.dataset['renderedAt']) - started);
        });
        observer.observe(chart, { attributes: true });
        (button as HTMLElement).click();
      }),
    { button, range },
  );
}

test('a year of history renders each view under 500 ms', async () => {
  const first = await launch();
  const electronPath = await first.app.evaluate(() => process.execPath);
  await first.app.close();
  seedHistory(electronPath);

  const { app, page } = await launch();
  try {
    // The dashboard is the first tab and shows the seeded history.
    const dashboard = page.locator('[data-tab-kind="dashboard"]:visible');
    await expect(dashboard).toBeVisible();
    const history = dashboard.locator('[data-chart="history"]');
    await expect(history).toHaveAttribute('data-rendered-at', /\d+/);

    const timings: Record<string, number> = {};
    for (const [label, range] of [
      ['1 year', '1y'],
      ['30 days', '30d'],
      ['24 hours', '24h'],
      ['7 days', '7d'],
    ] as const) {
      timings[range] = await timeRange(dashboard, label, range);
      expect(Number(await history.getAttribute('data-points'))).toBeGreaterThan(0);
    }
    console.log('history render times (ms):', JSON.stringify(timings));
    for (const [range, ms] of Object.entries(timings)) {
      expect(ms, `range ${range}`).toBeLessThan(BUDGET_MS);
    }

    const results = await new AxeBuilder({ page })
      .include('[data-tab-kind="dashboard"]')
      .withTags(wcagTags)
      // The default mode opens a blank page to finish the run, which Electron cannot do.
      .setLegacyMode(true)
      .analyze();
    expect(results.passes.length).toBeGreaterThan(0);
    expect(results.violations).toEqual([]);
  } finally {
    await app.close();
  }
});
