import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { SPIKE_PORT, releaseDir } from './paths';
import { serveReleaseDir, type ReleaseServer } from './server';

/**
 * macOS path before M5: the packaged, unsigned 0.0.1 app finds 0.0.2 on a local server,
 * shows a notice with the GitHub release page, and opens that page in the browser. It must
 * never download the update.
 */

const EXPECTED_URL = 'https://github.com/Rhomicom-Systems-Inc/boafodesk/releases/tag/v0.0.2';
const executablePath = join(
  releaseDir('0.0.1'),
  `mac-${process.arch}`,
  'Boafodesk.app',
  'Contents',
  'MacOS',
  'Boafodesk',
);

test.skip(process.platform !== 'darwin', 'macOS only');

let feedDir: string;
let server: ReleaseServer;

test.beforeAll(async () => {
  expect(existsSync(executablePath), `build 0.0.1 first: ${executablePath}`).toBe(true);
  feedDir = mkdtempSync(join(tmpdir(), 'kd-updater-feed-'));
  // The app only checks on macOS, so the zip named here is never fetched. Its hash is real
  // so the metadata has the same shape electron-builder writes.
  const zipName = 'Boafodesk-0.0.2-arm64-mac.zip';
  const zip = Buffer.from('placeholder for the 0.0.2 zip');
  writeFileSync(join(feedDir, zipName), zip);
  const sha512 = createHash('sha512').update(zip).digest('base64');
  writeFileSync(
    join(feedDir, 'latest-mac.yml'),
    [
      'version: 0.0.2',
      'files:',
      `  - url: ${zipName}`,
      `    sha512: ${sha512}`,
      `    size: ${zip.length}`,
      `path: ${zipName}`,
      `sha512: ${sha512}`,
      `releaseDate: '${new Date().toISOString()}'`,
      '',
    ].join('\n'),
  );
  server = await serveReleaseDir(feedDir, SPIKE_PORT);
});

test.afterAll(async () => {
  await server?.close();
  if (feedDir) rmSync(feedDir, { recursive: true, force: true });
});

async function launch(userDataDir: string): Promise<ElectronApplication> {
  return electron.launch({ executablePath, args: [`--user-data-dir=${userDataDir}`] });
}

test('finds 0.0.2 at startup and opens its release page', async () => {
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'kd-updater-user-')));
  const app = await launch(userData);
  try {
    const page = await app.firstWindow();
    expect(await app.evaluate(({ app: a }) => a.getVersion())).toBe('0.0.1');
    expect(await app.evaluate(({ app: a }) => a.getPath('userData'))).toBe(userData);

    // The startup check runs about 10 seconds after the first window shows.
    const notice = page.getByTestId('update-notice');
    await expect(notice).toHaveAttribute('data-state', 'available', { timeout: 30_000 });
    await expect(notice).toContainText('Version 0.0.2 is available.');
    expect(server.requests).toContain('/latest-mac.yml');

    // A manual check returns the same status.
    const status = await page.evaluate(() => window.boafodesk.invoke('updater:check'));
    expect(status).toEqual({ state: 'available', version: '0.0.2', downloadUrl: EXPECTED_URL });

    // Record what the app asks the OS to open instead of opening a browser.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __opened?: string[] }).__opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const download = notice.getByRole('button', { name: 'Download' });
    await download.focus();
    await expect(download).toBeFocused();
    await page.keyboard.press('Enter');
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []))
      .toEqual([EXPECTED_URL]);

    await expect(page.evaluate(() => window.boafodesk.invoke('updater:install'))).rejects.toThrow(
      /No update is ready/,
    );
    expect(server.requests.filter((p) => p.endsWith('.zip'))).toEqual([]);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});

test('checks in the background only when updates are turned on', async () => {
  const userData = realpathSync(mkdtempSync(join(tmpdir(), 'kd-updater-user-')));
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ 'updates.enabled': false }));
  const before = server.requests.length;
  const app = await launch(userData);
  try {
    const page = await app.firstWindow();
    await page.waitForTimeout(12_000);
    await expect(page.getByTestId('update-notice')).toHaveAttribute('data-state', 'idle');
    expect(server.requests.slice(before)).toEqual([]);
    // A check the user asks for runs anyway.
    const status = await page.evaluate(() => window.boafodesk.invoke('updater:check'));
    expect(status).toMatchObject({ state: 'available', version: '0.0.2' });
    expect(server.requests.length).toBeGreaterThan(before);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
