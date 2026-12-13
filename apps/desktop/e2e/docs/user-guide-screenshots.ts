import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  startTestServer,
  type TestServer,
} from '../../../../packages/ssh/src/main/test-support/ssh-server';
import {
  startTestFtpServer,
  type TestFtpServer,
} from '../../../../packages/transfer/src/engine/test-support/ftp-server';
import { startRfbStub, type RfbStub } from '../../../../packages/vnc/src/test-support/rfb-stub';
import { reply, startHttpServer, type MockServer } from '../api-mock-server';

/**
 * Screenshots for docs/user-guide.md, in Classic Light and Classic Dark.
 *
 * Each theme runs the same scenes against sample data: a demo project, a
 * home folder with an OpenSSH config, the in-process SSH, FTPS and VNC test
 * servers, a local HTTP server for the API client, a month of speed results
 * and a saved scan of documentation addresses (192.0.2.0/24). Before each
 * capture the visible page text is checked for this machine's user name,
 * host name, home folder, addresses and MAC addresses, and the run fails if
 * any of them shows.
 */

const appDir = resolve(__dirname, '../..');
const outputDir = resolve(appDir, '../../docs/images/user-guide');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const SSH_PASSWORD = 'docs-Ssh-Pa55-4d2a';
const FTP_USER = 'deploy';
const FTP_PASSWORD = 'docs-Ftp-Pa55-8c1e';
const VNC_PASSWORD = 'docs-Vnc-Pa55-3f7b';
const API_TOKEN = 'docs-Token-6a1d9e';
const VAULT_PASSWORD = 'docs-Vault-Pa55-2b8c';
/** Size of the sample remote desktop the VNC test server shows. */
const REMOTE_WIDTH = 1280;
const REMOTE_HEIGHT = 720;

const THEMES = [
  { id: 'classic-light', suffix: 'light' },
  { id: 'classic-dark', suffix: 'dark' },
] as const;

interface BoafodeskWindow {
  boafodesk: { invoke(channel: string, request?: unknown): Promise<unknown> };
}

// ---- Sample data ----

const README = `# Weather API

A small HTTP service that serves forecasts for the office dashboard.

## Endpoints

| Method | Path | Returns |
| ------ | ---- | ------- |
| GET | \`/forecast/:city\` | Five-day forecast |
| GET | \`/health\` | Service status |

## Running it

\`\`\`bash
npm install
npm start
\`\`\`

## How a request flows

\`\`\`mermaid
flowchart LR
  Client --> API[Weather API] --> Cache[(Cache)]
  API --> Provider[Forecast provider]
\`\`\`

## Rounding

Temperatures are rounded to the nearest half degree: $t' = \\frac{\\lfloor 2t + 0.5 \\rfloor}{2}$.

- [x] Forecast endpoint
- [x] Health check
- [ ] Rate limits
`;

const SERVER_TS = `import { createServer } from 'node:http';
import { forecastFor } from './forecast';

const port = Number(process.env['PORT'] ?? 8080);

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');

  if (url.pathname === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  const match = /^\\/forecast\\/([a-z-]+)$/.exec(url.pathname);
  if (match) {
    const days = await forecastFor(match[1]);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(days));
    return;
  }

  response.writeHead(404);
  response.end();
});

server.listen(port, () => {
  console.log(\`Weather API listening on port \${port}\`);
});
`;

const FORECAST_TS = `export interface Day {
  date: string;
  highC: number;
  lowC: number;
}

/** Rounds to the nearest half degree. */
export function round(value: number): number {
  return Math.floor(value * 2 + 0.5) / 2;
}

export async function forecastFor(city: string): Promise<Day[]> {
  const response = await fetch(\`https://forecast.example.com/v1/\${city}\`);
  const days = (await response.json()) as Day[];
  return days.map((day) => ({ ...day, highC: round(day.highC), lowC: round(day.lowC) }));
}
`;

const SSH_CONFIG = `Host web-prod
  HostName web1.example.com
  User deploy

Host web-staging
  HostName staging.example.com
  User deploy

Host db
  HostName db.example.com
  User admin
  ProxyJump web-prod

Host lab-desktop
  HostName lab-desktop.example.com
  User admin
`;

/** Hosts of the saved scan, all in the 192.0.2.0/24 documentation range. */
const SCAN_HOSTS = [
  {
    ip: '192.0.2.1',
    rttMs: 1.2,
    mac: '02:00:5e:00:02:01',
    vendor: 'Example Networks',
    reverseDns: 'router.example.com',
    mdnsName: null,
    netbiosName: null,
    openPorts: [
      { port: 53, service: 'domain' },
      { port: 80, service: 'http' },
      { port: 443, service: 'https' },
    ],
  },
  {
    ip: '192.0.2.10',
    rttMs: 2.4,
    mac: '02:00:5e:00:02:0a',
    vendor: 'Example Storage',
    reverseDns: 'nas.example.com',
    mdnsName: 'nas.local',
    netbiosName: 'NAS',
    openPorts: [
      { port: 22, service: 'ssh' },
      { port: 445, service: 'microsoft-ds' },
      { port: 5000, service: null },
    ],
  },
  {
    ip: '192.0.2.23',
    rttMs: 5.8,
    mac: '02:00:5e:00:02:17',
    vendor: 'Example Printers',
    reverseDns: null,
    mdnsName: 'office-printer.local',
    netbiosName: null,
    openPorts: [
      { port: 80, service: 'http' },
      { port: 631, service: 'ipp' },
      { port: 9100, service: 'jetdirect' },
    ],
  },
  {
    ip: '192.0.2.42',
    rttMs: 3.1,
    mac: '02:00:5e:00:02:2a',
    vendor: null,
    reverseDns: 'laptop.example.com',
    mdnsName: 'laptop.local',
    netbiosName: 'LAPTOP',
    openPorts: [{ port: 22, service: 'ssh' }],
  },
  {
    ip: '192.0.2.50',
    rttMs: 4.7,
    mac: '02:00:5e:00:02:32',
    vendor: 'Example Boards',
    reverseDns: 'lab-desktop.example.com',
    mdnsName: 'lab-desktop.local',
    netbiosName: null,
    openPorts: [
      { port: 22, service: 'ssh' },
      { port: 5900, service: 'vnc' },
    ],
  },
].map((host) => ({ alive: true, ...host }));

/**
 * Writes a month of speed results and the saved scan straight into the app's
 * database. Runs with Electron as Node, so better-sqlite3 loads the binary
 * built for Electron.
 */
const SEED_SCRIPT = `
const Database = require('better-sqlite3');
const [file, hostsJson] = process.argv.slice(1);
const db = new Database(file);
const now = Date.now();
const hour = 3600 * 1000;
db.prepare("INSERT INTO speed_networks (id, kind, name, detected_label, metered, detected_metered, last_seen_at) VALUES ('docs-home', 'wifi', 'Home Wi-Fi', 'Home Wi-Fi', 'auto', 0, ?)").run(now);
const result = db.prepare("INSERT INTO speed_results (started_at, provider, network_id, trigger, download_bps, upload_bps, latency_ms, jitter_ms, server) VALUES (?, 'cloudflare', 'docs-home', 'scheduled', ?, ?, ?, ?, 'docs')");
const hosts = JSON.parse(hostsJson);
const scan = db.prepare('INSERT INTO netscan_scans (name, target, started_at, host_count) VALUES (?, ?, ?, ?)');
const host = db.prepare('INSERT INTO netscan_hosts (scan_id, ip, data) VALUES (?, ?, ?)');
const ipNumber = (ip) => ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
db.transaction(() => {
  for (let i = 30 * 24; i > 0; i--) {
    const daily = Math.sin((i / 24) * 2 * Math.PI);
    const evening = Math.sin(i / 7);
    result.run(now - i * hour, 240e6 + 30e6 * daily - 25e6 * Math.abs(evening),
      48e6 + 6e6 * daily, 14 + 4 * Math.abs(evening), 1.5 + Math.abs(daily));
  }
  const id = scan.run('Office network', '192.0.2.0/24', now - 2 * hour, hosts.length).lastInsertRowid;
  for (const entry of hosts) host.run(id, ipNumber(entry.ip), JSON.stringify(entry));
})();
db.close();
`;

/**
 * What the test SSH server's shell prints: a login banner, an OSC 7 report of
 * the home folder (so the SFTP sidebar follows it) and a prompt.
 */
const SSH_GREETING = [
  'Welcome to web1 (Example Linux 6.8)\r\n',
  '\r\n',
  '  System load:  0.08    Memory usage: 31%\r\n',
  '  Disk usage:   42%     Uptime:       12 days\r\n',
  '\r\n',
  'Last login: Fri Dec 11 17:02:41 2026 from 192.0.2.42\r\n',
  '\x1b]7;file://web1/home/deploy\x07',
  '\x1b[32mdeploy@web1\x1b[0m:\x1b[34m~\x1b[0m$ ',
].join('');

/** What the API client's sample request gets back. */
const FORECAST_JSON = JSON.stringify(
  [
    { date: '2026-12-14', highC: 31.5, lowC: 24 },
    { date: '2026-12-15', highC: 32, lowC: 24.5 },
    { date: '2026-12-16', highC: 31, lowC: 23.5 },
  ],
  null,
  2,
);

/** The sample remote desktop, rendered to pixels and shown by the VNC test server. */
const REMOTE_DESKTOP = `<!doctype html>
<style>
  body { margin: 0; width: ${REMOTE_WIDTH}px; height: ${REMOTE_HEIGHT}px; overflow: hidden;
    font: 15px sans-serif; background: linear-gradient(135deg, #1d4e5f, #3c7a6b 60%, #c9a54b); }
  .panel { height: 30px; background: #1b1f24; color: #e6e6e6; display: flex;
    justify-content: space-between; align-items: center; padding: 0 14px; }
  .window { position: absolute; background: #fff; border-radius: 6px; overflow: hidden;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); }
  .title { background: #e3e5e8; color: #222; padding: 6px 12px; font-size: 14px; }
  .term { left: 80px; top: 90px; width: 640px; background: #101418; }
  .term pre { margin: 0; padding: 12px; color: #d8dee4; font: 14px/1.45 monospace; }
  .term b { color: #7ec27e; font-weight: normal; }
  .card { left: 780px; top: 150px; width: 400px; }
  .card div.body { padding: 16px; color: #222; }
  .card h1 { margin: 0 0 6px; font-size: 40px; font-weight: 300; }
  .card p { margin: 4px 0; color: #555; }
</style>
<div class="panel"><span>Applications</span><span>Fri 11 Dec 17:05</span></div>
<div class="window term"><div class="title">admin@lab-desktop: ~</div><pre><b>admin@lab-desktop</b>:~ $ uptime
 17:05:12 up 12 days,  3:41,  1 user,  load average: 0.08, 0.05, 0.01
<b>admin@lab-desktop</b>:~ $ df -h /
Filesystem      Size  Used Avail Use% Mounted on
/dev/root        29G  7.9G   20G  29% /
<b>admin@lab-desktop</b>:~ $ </pre></div>
<div class="window card"><div class="title">Office dashboard</div><div class="body">
  <h1>31.5 &deg;C</h1><p>Accra, partly cloudy</p><p>Weather API: ok</p><p>Backups: last run 02:00</p>
</div></div>
`;

// ---- Run state ----

/** The sample home folder. Its path shows in the transfer tab, so it is kept short. */
const root = join(process.platform === 'win32' ? tmpdir() : '/tmp', 'boafodesk-demo');
const home = root;
const project = join(home, 'projects', 'weather-api');
/** Everything else lives in a hidden folder, out of the sample home's listings. */
const work = join(root, '.docs');
/** Seeded once; each theme starts from a fresh copy of it. */
const seededUserData = join(work, 'user-data-seeded');
const userData = join(work, 'user-data');
const sftpRoot = join(work, 'sftp');
const sftpHome = join(sftpRoot, 'home', 'deploy');
const ftpRoot = join(work, 'ftp');

let sshServer: TestServer;
let ftpServer: TestFtpServer;
let vncServer: RfbStub;
let apiServer: MockServer;

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function createSampleFiles(): void {
  rmSync(root, { recursive: true, force: true });
  for (const dir of [home, seededUserData, sftpRoot, ftpRoot]) mkdirSync(dir, { recursive: true });
  write(join(home, '.ssh', 'config'), SSH_CONFIG);
  write(join(home, '.zshrc'), "PROMPT='%F{green}demo%f %F{blue}%~%f %# '\n");
  write(join(home, '.bashrc'), "PS1='demo \\w \\$ '\n");
  write(join(project, 'README.md'), README);
  write(join(project, 'src', 'server.ts'), SERVER_TS);
  write(join(project, 'src', 'forecast.ts'), FORECAST_TS);
  write(
    join(project, 'package.json'),
    '{\n  "name": "weather-api",\n  "version": "1.2.0",\n  "scripts": { "start": "node dist/server.js" }\n}\n',
  );
  write(join(project, 'docs', 'deploy.md'), '# Deploying\n\nCopy `dist/` to the web server.\n');
  for (const name of ['app.log', 'access.log']) write(join(sftpHome, 'logs', name), 'ok\n');
  write(join(sftpHome, 'deploy.sh'), '#!/bin/sh\n');
  write(join(sftpHome, 'notes.txt'), 'Server notes\n');
  write(join(ftpRoot, 'index.html'), '<!doctype html><title>Weather</title>\n');
  write(join(ftpRoot, 'robots.txt'), 'User-agent: *\n');
  write(join(ftpRoot, 'assets', 'site.css'), 'body { margin: 0; }\n');
  write(join(ftpRoot, 'backups', 'site-2026-11.zip'), 'zip\n');
}

/** Text that must never appear in a screenshot: this machine's identity. */
function privateNeedles(): string[] {
  const needles = new Set<string>([userInfo().username, homedir()]);
  const host = hostname();
  needles.add(host);
  needles.add(host.split('.')[0] ?? host);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      needles.add(entry.address);
      if (entry.mac !== '00:00:00:00:00:00') needles.add(entry.mac);
    }
  }
  return [...needles].filter((needle) => needle.length >= 3);
}

const needles = privateNeedles();

/** Fails when any visible text or field value holds one of the needles. */
async function assertNoPrivateData(page: Page, scene: string): Promise<void> {
  const shown = await page.evaluate(() => {
    const parts: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest('select, script, style')) continue;
      if (parent.checkVisibility()) parts.push(node.textContent ?? '');
    }
    for (const field of document.querySelectorAll('input, textarea, select')) {
      if (!(field as HTMLElement).checkVisibility()) continue;
      if (field instanceof HTMLSelectElement) {
        parts.push(field.selectedOptions[0]?.textContent ?? '');
      } else {
        parts.push((field as HTMLInputElement).value);
      }
    }
    return parts.join('\n').toLowerCase();
  });
  for (const needle of needles) {
    expect(shown.includes(needle.toLowerCase()), `${scene} shows private data`).toBe(false);
  }
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

async function capture(page: Page, scene: string, suffix: string, clip?: Locator): Promise<void> {
  await settle(page);
  await assertNoPrivateData(page, scene);
  const path = join(outputDir, `${scene}-${suffix}.png`);
  if (clip) await clip.screenshot({ path });
  else await page.screenshot({ path });
}

function invoke(page: Page, channel: string, request?: unknown): Promise<unknown> {
  return page.evaluate(
    ({ channel: name, request: body }) =>
      (window as unknown as BoafodeskWindow).boafodesk.invoke(name, body),
    { channel, request },
  );
}

function appEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined) env[key] = value;
  }
  // The sample home folder replaces the real one, so the terminal prompt, the
  // OpenSSH config and file pickers show sample data only.
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    ZDOTDIR: home,
    SHELL: process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash',
    BOAFODESK_E2E: '1',
    BOAFODESK_E2E_CONFIRM: 'yes',
  };
}

async function launch(dataDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${dataDir}`],
    cwd: appDir,
    env: appEnv(),
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('toolbar', { name: 'Workbench' })).toBeVisible();
  return { app, page };
}

/** Makes the next open dialog in main pick `path`. */
async function answerOpenDialog(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
  }, path);
}

async function openFile(app: ElectronApplication, page: Page, path: string): Promise<void> {
  await answerOpenDialog(app, path);
  await page.locator('body').focus();
  await page.keyboard.press(`${mod}+o`);
}

/** Makes every message box in main answer with its first button. */
async function answerMessageBoxes(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (() =>
      Promise.resolve({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
  });
}

async function runCommand(page: Page, title: string): Promise<void> {
  await page.locator('body').focus();
  await page.keyboard.press(`${mod}+Shift+p`);
  await page.keyboard.type(title);
  await page.getByRole('option', { name: new RegExp(`^${title}`) }).click();
}

/**
 * Renders REMOTE_DESKTOP in a hidden window in main and returns its pixels in
 * the order noVNC asks for: red, green, blue, unused.
 */
async function remoteDesktopPixels(app: ElectronApplication): Promise<Buffer> {
  const bitmap = await app.evaluate(
    async ({ BrowserWindow }, { html, width, height }) => {
      const win = new BrowserWindow({
        show: false,
        width,
        height,
        useContentSize: true,
        webPreferences: { offscreen: true },
      });
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const image = await win.webContents.capturePage();
        return image.resize({ width, height }).toBitmap().toString('base64');
      } finally {
        win.destroy();
      }
    },
    { html: REMOTE_DESKTOP, width: REMOTE_WIDTH, height: REMOTE_HEIGHT },
  );
  // toBitmap gives blue, green, red, alpha.
  const pixels = Buffer.from(bitmap, 'base64');
  for (let i = 0; i < pixels.length; i += 4) {
    const blue = pixels[i]!;
    pixels[i] = pixels[i + 2]!;
    pixels[i + 2] = blue;
  }
  return pixels;
}

function toolbarButton(page: Page, name: string): Locator {
  return page.getByRole('toolbar', { name: 'Workbench' }).getByRole('button', { name, exact: true });
}

/** Starts the app once so it creates its database, then fills in sample results. */
async function prepareUserData(): Promise<void> {
  const { app, page } = await launch(seededUserData);
  const electronPath = await app.evaluate(() => process.execPath);
  await invoke(page, 'settings:set', { key: 'terminal.gpuRendering', value: false });
  await app.close();
  execFileSync(
    electronPath,
    ['-e', SEED_SCRIPT, join(seededUserData, 'boafodesk.db'), JSON.stringify(SCAN_HOSTS)],
    { cwd: appDir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
  );
}

test.beforeAll(async () => {
  mkdirSync(outputDir, { recursive: true });
  createSampleFiles();
  sshServer = await startTestServer({
    users: { deploy: { password: SSH_PASSWORD } },
    sftpRoot,
    shellGreeting: SSH_GREETING,
  });
  ftpServer = await startTestFtpServer({
    root: ftpRoot,
    user: FTP_USER,
    password: FTP_PASSWORD,
    security: 'explicit',
  });
  vncServer = await startRfbStub({
    password: VNC_PASSWORD,
    width: REMOTE_WIDTH,
    height: REMOTE_HEIGHT,
    name: 'lab-desktop',
  });
  apiServer = await startHttpServer((_request, response) => {
    // No Date header, so the response looks the same on every run.
    response.sendDate = false;
    reply(response, 200, FORECAST_JSON, { 'Content-Type': 'application/json' });
  });
  await prepareUserData();
});

test.afterAll(async () => {
  await sshServer?.close();
  await ftpServer?.close();
  await vncServer?.close();
  await apiServer?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

for (const theme of THEMES) {
  test(`user guide screenshots in ${theme.id}`, async () => {
    const shot = (page: Page, scene: string, clip?: Locator) =>
      capture(page, scene, theme.suffix, clip);
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    cpSync(seededUserData, userData, { recursive: true });
    const { app, page } = await launch(userData);
    try {
      await invoke(page, 'settings:set', { key: 'ui.theme', value: theme.id });
      await page.waitForFunction((id) => document.documentElement.dataset['theme'] === id, theme.id);

      // Speed dashboard, the first tab at startup.
      const dashboard = page.locator('[data-tab-kind="dashboard"]:visible');
      await expect(dashboard.getByRole('button', { name: '30 days' })).toBeVisible();
      await dashboard.getByRole('button', { name: '30 days' }).click();
      // Let the live graph collect a few seconds of samples.
      await page.waitForTimeout(5000);
      await shot(page, 'speed-dashboard');
      const history = dashboard.getByRole('region', { name: 'History' });
      await history.scrollIntoViewIfNeeded();
      await shot(page, 'speed-history', history);

      // Markdown, with the outline in the sidebar.
      await openFile(app, page, join(project, 'README.md'));
      const markdown = page.locator('[data-tab-kind="markdown"]:visible');
      await expect(markdown.locator('.mermaid svg, svg').first()).toBeVisible();
      await page.getByRole('button', { name: 'Outline', exact: true }).click();
      await shot(page, 'markdown');

      // Code editor beside the project's files.
      await answerOpenDialog(app, project);
      await page.getByRole('button', { name: 'Files', exact: true }).click();
      await page.getByRole('button', { name: 'Add folder', exact: true }).click();
      await expect(page.getByRole('treeitem', { name: /weather-api/ })).toBeVisible();
      await openFile(app, page, join(project, 'src', 'server.ts'));
      await expect(page.locator('[data-tab-kind="code"]:visible .cm-content')).toBeVisible();
      await shot(page, 'code');

      // Two groups side by side.
      await page.keyboard.press(`${mod}+\\`);
      await openFile(app, page, join(project, 'src', 'forecast.ts'));
      await shot(page, 'tabs-and-splits');

      // Command palette.
      await page.keyboard.press(`${mod}+Shift+p`);
      await page.keyboard.type('split');
      await shot(page, 'command-palette');
      await page.keyboard.press('Escape');

      // Local terminal in the sample project.
      await toolbarButton(page, 'New Terminal').click();
      const terminal = page.locator('[data-tab-kind="terminal"]:visible .xterm');
      await expect(terminal).toBeVisible();
      await terminal.click();
      for (const line of ['cd ~/projects/weather-api && clear', 'ls', 'head -4 README.md']) {
        // Wait for the shell between commands, so typed text never races its output.
        await page.waitForTimeout(700);
        await page.keyboard.type(line);
        await page.keyboard.press('Enter');
      }
      await page.waitForTimeout(700);
      await shot(page, 'terminal');

      // Rename the terminal tab, then show the tab menu that holds Duplicate and Rename tab.
      const terminalTab = page
        .getByRole('tab')
        .filter({ has: page.locator('[data-badge=">_"]') });
      await terminalTab.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename tab' }).click();
      await expect(page.getByRole('combobox')).toBeFocused();
      await page.keyboard.press(`${mod}+a`);
      await page.keyboard.type('weather-api dev');
      await expect(page.getByRole('option', { name: 'Rename to "weather-api dev"' })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(terminalTab).toHaveAccessibleName(/^weather-api dev/);
      await terminalTab.click({ button: 'right' });
      await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Rename tab' })).toBeVisible();
      await shot(page, 'tab-menu');
      await page.keyboard.press('Escape');

      // SSH: sessions imported from the OpenSSH config, and the host key question.
      await page.getByRole('button', { name: 'SSH sessions', exact: true }).click();
      await page.getByRole('button', { name: 'Import OpenSSH config', exact: true }).click();
      await expect(page.getByRole('treeitem', { name: /web-prod/ })).toBeVisible();
      await toolbarButton(page, 'SSH: Quick connect').click();
      await page.keyboard.type(`deploy@127.0.0.1:${sshServer.port}`);
      // Imported sessions also match "deploy", so pick the typed target itself.
      await page
        .getByRole('option', { name: new RegExp(`^Connect to deploy@127\\.0\\.0\\.1:${sshServer.port}`) })
        .click();
      await expect(page.getByText('Unknown host')).toBeVisible();
      await shot(page, 'ssh-host-key');

      // SFTP sidebar of the connected session.
      await page.getByRole('button', { name: 'Accept and connect' }).click();
      const ssh = page.locator('[data-tab-kind="ssh"]:visible');
      await ssh.getByLabel('Password', { exact: true }).fill(SSH_PASSWORD);
      await ssh.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('button', { name: 'SFTP files', exact: true }).click();
      const sftp = page.getByRole('complementary', { name: 'SFTP files' });
      await expect(sftp.getByRole('option', { name: /^notes\.txt,/ })).toBeVisible();
      await shot(page, 'sftp-sidebar');

      // Close the left group so the remaining tabs get the full width.
      await page.getByRole('tab', { name: /Speed/ }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Close all', exact: true }).click();
      await expect(page.getByRole('tab', { name: /README\.md/ })).toHaveCount(0);

      // Transfer tab over FTPS.
      await page.locator('body').focus();
      await page.keyboard.press(`${mod}+Alt+t`);
      const transfer = page.locator('[data-tab-kind="transfer"]:visible');
      const form = transfer.getByRole('form', { name: 'Quick connect' });
      await form.getByLabel('Protocol', { exact: true }).selectOption('ftps-explicit');
      await form.getByLabel('Host', { exact: true }).fill(ftpServer.host);
      await form.getByLabel('Port', { exact: true }).fill(String(ftpServer.port));
      await form.getByLabel('User name', { exact: true }).fill(FTP_USER);
      await form.getByRole('button', { name: 'Connect', exact: true }).click();
      const passwordForm = transfer.getByRole('form', { name: /^Password for / });
      await passwordForm.getByLabel('Password', { exact: true }).fill(FTP_PASSWORD);
      await passwordForm.getByRole('button', { name: 'Connect', exact: true }).click();
      const certificate = transfer.getByRole('form', { name: 'Check the server certificate' });
      await certificate.getByRole('button', { name: 'Accept and connect' }).click();
      await expect(
        transfer.getByRole('listbox', { name: 'Remote files' }).getByRole('option', {
          name: /^index\.html /,
        }),
      ).toBeVisible();
      await answerOpenDialog(app, project);
      await transfer
        .getByRole('toolbar', { name: 'Local file actions' })
        .getByRole('button', { name: 'Choose folder' })
        .click();
      await expect(
        transfer.getByRole('listbox', { name: 'Local files' }).getByRole('option', {
          name: /^README\.md /,
        }),
      ).toBeVisible();
      await shot(page, 'transfer');

      // IP scanner showing the saved scan.
      await toolbarButton(page, 'New IP Scanner').click();
      const scanner = page.locator('[data-tab-kind="scanner"]:visible');
      await scanner.getByRole('button', { name: 'Open Office network' }).click();
      await expect(scanner.getByText('lab-desktop.local')).toBeVisible();
      await shot(page, 'scanner');


      // Theme picker in Settings.
      await toolbarButton(page, 'Open settings').click();
      const settings = page.locator('[data-tab-kind="settings"]:visible');
      await settings.getByRole('radio', { name: /^Classic Dark/ }).scrollIntoViewIfNeeded();
      await shot(page, 'settings-themes');

      // Close the earlier tabs, so the next scenes have one row of tabs.
      await answerMessageBoxes(app);
      await page.getByRole('tab', { name: /^Settings/ }).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Close all', exact: true }).click();
      await expect(page.getByRole('tab')).toHaveCount(0);

      // VNC viewer connected to a saved connection, with the sample desktop.
      await runCommand(page, 'VNC: New connection');
      const vnc = page.locator('[data-tab-kind="vnc"]:visible');
      await vnc.getByLabel('Name', { exact: true }).fill('Lab desktop');
      await vnc.getByLabel('Host', { exact: true }).fill(vncServer.host);
      await vnc.getByLabel('Port', { exact: true }).fill(String(vncServer.port));
      await vnc.getByLabel('Route', { exact: true }).selectOption({ label: 'Direct (not encrypted)' });
      await vnc.getByLabel('Password', { exact: true }).fill(VNC_PASSWORD);
      await vnc.getByRole('button', { name: 'Save connection' }).click();
      const updates = vncServer.messages.length;
      await vnc.getByRole('button', { name: 'Connect to Lab desktop' }).click();
      await expect(vnc.getByText('Connected to lab-desktop')).toBeVisible({ timeout: 20_000 });
      await vncServer.waitFor(() =>
        vncServer.messages
          .slice(updates)
          .some((message) => message.kind === 'FramebufferUpdateRequest'),
      );
      vncServer.sendFramebufferUpdate(undefined, await remoteDesktopPixels(app));
      const scale = vnc.getByRole('button', { name: 'Scale to fit' });
      if ((await scale.getAttribute('aria-pressed')) !== 'true') await scale.click();
      await expect(vnc.locator('.kd-vnc-screen canvas')).toBeVisible();
      await page.waitForTimeout(500);
      await shot(page, 'vnc-viewer');

      // API client: a request with a token saved in the vault, and its response.
      await runCommand(page, 'API: New request');
      const request = page.locator('[data-tab-kind="api-request"]:visible');
      await request.getByLabel('URL', { exact: true }).fill(`${apiServer.origin}/forecast/accra`);
      await request.getByLabel('Sign-in type').selectOption('bearer');
      await request.getByLabel('Token', { exact: true }).fill(API_TOKEN);
      await request.getByRole('button', { name: 'Save to vault' }).click();
      await expect(request.locator('.kd-badge:visible', { hasText: 'Saved in vault' })).toHaveCount(
        1,
      );
      await request.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(request.locator('.kd-api-response-head')).toContainText('200');
      await expect(request.locator('.kd-api-body')).toContainText('2026-12-16');
      // Scroll so the method and URL row is at the top, with the sign-in
      // section and the response status below it.
      await request
        .getByLabel('URL', { exact: true })
        .evaluate((url) => url.scrollIntoView({ block: 'start' }));
      await shot(page, 'api-client');

      // Creating a master-password vault for the passwords saved above.
      await runCommand(page, 'Vault: Create master-password vault');
      const vault = page.getByRole('dialog', { name: 'Create a master-password vault' });
      await vault.getByLabel('New master password', { exact: true }).fill(VAULT_PASSWORD);
      await vault.getByLabel('Confirm master password', { exact: true }).fill(VAULT_PASSWORD);
      await shot(page, 'vault');
      await vault.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(vault).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
