import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

/**
 * M4 acceptance: a speed test against a LibreSpeed server in a container
 * reaches the result card, history and the chart, and records the public IP
 * the server reports when that is turned on.
 *
 * The test starts the official LibreSpeed image with Docker and skips when
 * Docker cannot run Linux containers, as on Windows CI runners. Set BOAFODESK_E2E_LIBRESPEED_URL to use a server
 * that is already running instead.
 */

const appDir = resolve(__dirname, '..');
// Pinned by digest so the test server cannot change under the test.
const IMAGE =
  'ghcr.io/librespeed/speedtest@sha256:123b97de691b03aa2d04fe8c8a46d25792a5e7d4c7b8fb0412ecb8aa9daa572c';
const CONTAINER = `boafodesk-e2e-librespeed-${process.pid}`;

let serverUrl: string | null = process.env['BOAFODESK_E2E_LIBRESPEED_URL'] ?? null;
let startedContainer = false;
let root: string;

function docker(args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** True if Docker runs and can start Linux containers, which the image is. */
function dockerAvailable(): boolean {
  try {
    return docker(['info', '--format', '{{.OSType}}']).trim() === 'linux';
  } catch {
    return false;
  }
}

async function waitForServer(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const response = await fetch(new URL('backend/empty.php', url));
      if (response.ok) return;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error(`LibreSpeed at ${url} did not start`);
    await new Promise((done) => setTimeout(done, 500));
  }
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  if (serverUrl === null) {
    if (!dockerAvailable()) return;
    docker([
      'run',
      '-d',
      '--rm',
      '--name',
      CONTAINER,
      '-e',
      'MODE=standalone',
      '-p',
      '127.0.0.1::8080',
      IMAGE,
    ]);
    startedContainer = true;
    const port = docker(['port', CONTAINER, '8080/tcp']).trim().split(':').pop();
    serverUrl = `http://127.0.0.1:${port}/`;
  }
  await waitForServer(serverUrl);
});

test.afterAll(() => {
  if (startedContainer) docker(['stop', CONTAINER]);
});

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boafodesk-m4-ls-'));
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('a LibreSpeed test reaches the result card, history and the chart', async () => {
  test.skip(
    serverUrl === null,
    'Needs Docker with Linux containers or BOAFODESK_E2E_LIBRESPEED_URL',
  );
  test.setTimeout(150_000);
  const home = join(root, 'home');
  const userData = join(root, 'user-data');
  for (const dir of [home, userData]) mkdirSync(dir);

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  try {
    const page = await app.firstWindow();
    const dashboard = page.locator('[data-tab-kind="dashboard"]:visible');
    await expect(dashboard).toBeVisible();
    const history = dashboard.locator('[data-chart="history"]');
    await expect(
      dashboard.locator('.kd-speed-muted', { hasText: 'No speed tests in this range yet' }),
    ).toBeVisible();

    // Point the app at the server, then pick LibreSpeed and run.
    const url = dashboard.getByLabel('LibreSpeed server URL', { exact: true });
    await url.fill(serverUrl!);
    await url.press('Tab');
    const provider = dashboard.getByLabel('Provider', { exact: true });
    await expect(provider.locator('option[value="librespeed"]')).toBeEnabled();
    await provider.selectOption('librespeed');
    const publicIp = dashboard.locator('.kd-speed-metric', { hasText: 'Public IP' }).locator('dd');
    await expect(publicIp).toHaveText('n/a');
    await dashboard.getByLabel('Record public IP', { exact: true }).check();
    await dashboard.getByRole('button', { name: 'Run test', exact: true }).click();

    // The privacy notice comes first.
    const notice = dashboard.getByRole('dialog', { name: 'Before testing with LibreSpeed' });
    await notice.getByRole('button', { name: 'Accept and continue', exact: true }).click();

    // The result lands on the card, in history and on the chart.
    await expect(dashboard.getByText('Done', { exact: true })).toBeVisible({ timeout: 120_000 });
    const download = dashboard.locator('.kd-speed-metric', { hasText: 'Download' }).locator('dd');
    await expect(download).toHaveText(/^\d+(\.\d+)? [GMk]bps$/);
    // The server reports the address it saw, here Docker's side of the port mapping.
    await expect(publicIp).toHaveText(/^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:.]*:[0-9a-f:.]*)$/);
    await expect(history).toHaveAttribute('data-points', '1');
    const network = dashboard.getByLabel('Network', { exact: true });
    await expect(network.locator('option')).not.toHaveCount(1);
  } finally {
    await app.close();
  }
});
