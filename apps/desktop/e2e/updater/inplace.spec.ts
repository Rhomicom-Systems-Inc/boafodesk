import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { SPIKE_PORT, releaseDir } from './paths';
import { serveReleaseDir, type ReleaseServer } from './server';

/**
 * Windows (NSIS) and Linux AppImage: an unsigned 0.0.1 downloads 0.0.2 from a local server,
 * installs it when the user clicks restart, and comes back as 0.0.2. Runs in CI on
 * windows-latest and ubuntu-latest (.github/workflows/updater-spike.yml).
 */

const isWindows = process.platform === 'win32';
test.skip(!isWindows && process.platform !== 'linux', 'Windows and Linux only');

let server: ReleaseServer;
let workDir: string;
let executablePath: string;

function findArtifact(dir: string, pattern: RegExp): string {
  const name = readdirSync(dir).find((f) => pattern.test(f));
  if (!name) throw new Error(`No file matching ${pattern} in ${dir}`);
  return join(dir, name);
}

/** Installs 0.0.1 the way a user would and returns the app's executable. */
function install001(): string {
  if (isWindows) {
    const setup = findArtifact(releaseDir('0.0.1'), /Setup.*\.exe$/);
    const installDir = join(workDir, 'app');
    const result = spawnSync(setup, ['/S', `/D=${installDir}`], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`Installer failed: ${result.status} ${result.error}`);
    const exe = join(installDir, 'Boafodesk.exe');
    if (!existsSync(exe)) throw new Error(`Installed app not found at ${exe}`);
    return exe;
  }
  // No version in the file name, so the updater replaces this same file.
  const appImage = join(workDir, 'Boafodesk.AppImage');
  copyFileSync(findArtifact(releaseDir('0.0.1'), /\.AppImage$/), appImage);
  chmodSync(appImage, 0o755);
  return appImage;
}

function windowsFileVersion(exe: string): string {
  return execFileSync(
    'powershell',
    ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${exe}').VersionInfo.ProductVersion`],
    { encoding: 'utf8' },
  ).trim();
}

/** Stops the copy of the app the updater relaunched, so the test can start its own. */
function killRelaunchedApp(): void {
  if (isWindows) {
    const result = spawnSync('taskkill', ['/F', '/T', '/IM', 'Boafodesk.exe'], {
      encoding: 'utf8',
    });
    console.log('taskkill:', result.status, result.stdout.trim(), result.stderr.trim());
    return;
  }
  const lines = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n');
  for (const line of lines) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    if (match[2].includes(workDir) || match[2].includes('/.mount_Kented')) {
      console.log('Stopping relaunched process', match[1], match[2]);
      try {
        process.kill(Number(match[1]), 'SIGTERM');
      } catch (error) {
        console.log('Process already gone:', match[1], error);
      }
    }
  }
}

async function launch(userDataDir: string): Promise<ElectronApplication> {
  const app = await electron.launch({ executablePath, args: [`--user-data-dir=${userDataDir}`] });
  // The updater logs to the console. Pass it through so a failed CI run shows what happened.
  const pid = app.process().pid;
  app.process().stdout?.on('data', (data: Buffer) => process.stdout.write(`[app ${pid}] ${data}`));
  app.process().stderr?.on('data', (data: Buffer) => process.stdout.write(`[app ${pid}] ${data}`));
  return app;
}

test.beforeAll(async () => {
  for (const version of ['0.0.1', '0.0.2']) {
    expect(existsSync(releaseDir(version)), `build ${version} first`).toBe(true);
  }
  workDir = realpathSync(mkdtempSync(join(tmpdir(), 'kd-updater-inplace-')));
  executablePath = install001();
  server = await serveReleaseDir(releaseDir('0.0.2'), SPIKE_PORT);
});

test.afterAll(async () => {
  await server?.close();
});

test('0.0.1 updates itself to 0.0.2', async () => {
  const userData = join(workDir, 'user-data');
  const feed = isWindows ? '/latest.yml' : '/latest-linux.yml';

  const first = await launch(userData);
  const page = await first.firstWindow();
  expect(await first.evaluate(({ app }) => app.getVersion())).toBe('0.0.1');

  // Startup check after about 10 seconds, then a background download.
  const notice = page.getByTestId('update-notice');
  await expect(notice).toHaveAttribute('data-state', 'ready', { timeout: 180_000 });
  await expect(notice).toContainText('Version 0.0.2 is ready to install.');
  expect(server.requests).toContain(feed);
  console.log('Requests so far:', server.requests);

  // Wait for the process to exit, not for Playwright's 'close' event. On Linux the old
  // AppImage's FUSE mount helper keeps the app's output pipes open while the relaunched
  // version runs, so 'close' only fires once the test stops that copy.
  const exited = new Promise<void>((resolve) => first.process().once('exit', () => resolve()));
  await notice.getByRole('button', { name: 'Restart to update' }).click();
  await Promise.race([
    exited,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('0.0.1 did not exit within 60 seconds')), 60_000),
    ),
  ]);

  if (isWindows) {
    await expect
      .poll(() => windowsFileVersion(executablePath), { timeout: 180_000, intervals: [2_000] })
      .toMatch(/^0\.0\.2(\.0)?$/); // Windows reports four parts: 0.0.2.0
  }
  // Give the relaunched copy time to start, then stop it.
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  killRelaunchedApp();
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const second = await launch(userData);
  try {
    const page2 = await second.firstWindow();
    const info = await page2.evaluate(() => window.boafodesk.invoke('app:info'));
    expect(info.version).toBe('0.0.2');
    const status = await page2.evaluate(() => window.boafodesk.invoke('updater:check'));
    expect(status).toEqual({ state: 'none' });
  } finally {
    await second.close();
  }
});
