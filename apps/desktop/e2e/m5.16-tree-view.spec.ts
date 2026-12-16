import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { reply, startHttpServer, type MockServer } from './api-mock-server';
import { appDir, wcagTags } from './fixtures';

/**
 * M5.16 checks for the XML and JSON tree view: the code editor stays the
 * default, the tree follows saves, JSON numbers and repeated keys show as
 * written, hostile XML reaches nothing, and the tab restores and moves. Run
 * `pnpm build` first.
 */

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const FIXTURES = resolve(appDir, '../../packages/viewers/src/tree/fixtures');

let dir: string;
let remote: MockServer;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'boafodesk-tree-'));
  remote = await startHttpServer((_request, response) => reply(response, 200, 'remote'));
});

test.afterEach(async () => {
  await remote.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let launches = 0;

/** Each launch has its own user data, unless a test names a session to start again. */
function launch(
  files: string[] = [],
  session = `user-${++launches}`,
): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.', `--user-data-dir=${join(dir, session)}`, ...files],
    cwd: appDir,
  });
}

async function readyWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
  return page;
}

const treeTab = (page: Page) => page.locator('[data-tab-kind="tree"]:visible');
const codeTab = (page: Page) => page.locator('[data-tab-kind="code"]:visible');

/** Waits for the code editor of a file given on the command line, then presses Tree. */
async function openTree(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('tab', { name: new RegExp(`^${name}`) })).toBeVisible();
  await expect(codeTab(page).locator('.cm-content')).toBeVisible();
  const treeButton = codeTab(page).getByRole('button', { name: 'Tree', exact: true });
  await expect(treeButton).toBeVisible();
  await treeButton.click();
  await expect(treeTab(page)).toBeVisible();
}

async function runCommand(page: Page, title: string): Promise<void> {
  await page.locator('body').focus();
  await page.keyboard.press(`${mod}+Shift+p`);
  await page.keyboard.type(title);
  await page.getByRole('option', { name: new RegExp(`^${title}`) }).click();
}

function write(name: string, text: string | Buffer): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

test('XML, JSON and SVG open in the code editor, and Tree opens in a split to the right', async () => {
  const json = write('data.json', '{"a":1}');
  const app = await launch([json]);
  try {
    const page = await readyWindow(app);
    await expect(codeTab(page).locator('.cm-content')).toBeVisible();
    await expect(page.locator('[data-tab-kind="tree"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Tree', exact: true }).click();
    await expect(treeTab(page)).toBeVisible();
    const treeBox = await treeTab(page).boundingBox();
    const codeBox = await codeTab(page).boundingBox();
    expect(treeBox?.x ?? 0).toBeGreaterThan(codeBox?.x ?? 0);
  } finally {
    await app.close();
  }

  for (const [name, text] of [
    ['feed.xml', '<feed><entry/></feed>'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'],
  ] as const) {
    const second = await launch([write(name, text)]);
    try {
      const page = await readyWindow(second);
      await expect(codeTab(page).locator('.cm-content')).toBeVisible();
      await expect(page.locator('[data-tab-kind="tree"]')).toHaveCount(0);
      await expect(page.locator('[data-tab-kind="image"]')).toHaveCount(0);
    } finally {
      await second.close();
    }
  }
});

test('the tree shows a saved change within a second, numbers as written and repeated keys', async () => {
  const file = write('numbers.json', '{"big": 12345678901234567890, "dup": 1, "dup": 2}');
  const app = await launch([file]);
  try {
    const page = await readyWindow(app);
    await openTree(page, 'numbers.json');
    const tree = treeTab(page);
    await expect(tree.getByRole('treeitem').first()).toBeVisible();
    await tree.getByRole('button', { name: 'Expand all' }).click();
    await expect(tree.getByText('12345678901234567890')).toBeVisible();
    await expect(tree.getByText('repeated key').first()).toBeVisible();
    await expect(tree.locator('.kd-tree-issue-warning')).toHaveCount(1);

    writeFileSync(file, '{"big": 12345678901234567890, "added": "fresh"}');
    await expect(tree.getByText('fresh')).toBeVisible({ timeout: 1000 });
  } finally {
    await app.close();
  }
});

test('a .jsonc file with comments opens, and a .json file with one lists an error', async () => {
  const text = '{\n  // a comment\n  "a": [1, 2,],\n}\n';
  const jsonc = write('settings.jsonc', text);
  const first = await launch([jsonc]);
  try {
    const page = await readyWindow(first);
    await openTree(page, 'settings.jsonc');
    await expect(treeTab(page).getByRole('treeitem').first()).toBeVisible();
    await expect(treeTab(page).locator('.kd-tree-issues')).toBeHidden();
  } finally {
    await first.close();
  }

  const json = write('settings.json', text);
  const second = await launch([json]);
  try {
    const page = await readyWindow(second);
    await openTree(page, 'settings.json');
    const issues = treeTab(page).locator('.kd-tree-issues');
    await expect(issues).toBeVisible();
    await expect(issues.locator('.kd-tree-issue-error').first()).toBeVisible();
    expect(await issues.locator('.kd-tree-issue-error').count()).toBeGreaterThanOrEqual(2);
  } finally {
    await second.close();
  }
});

test('a not well formed XML file lists its errors and Go to source reaches the line', async () => {
  const file = write('broken.xml', readFileSync(join(FIXTURES, 'not-well-formed.xml')));
  const app = await launch([file]);
  try {
    const page = await readyWindow(app);
    await openTree(page, 'broken.xml');
    const tree = treeTab(page);
    const errors = tree.locator('.kd-tree-issue-error');
    await expect(errors.first()).toBeVisible();
    await expect(tree.getByRole('tree')).toHaveCount(0);
    const count = await errors.count();
    for (let i = 0; i < count; i += 1) {
      const issue = errors.nth(i);
      const place = (await issue.locator('.kd-tree-issue-place').textContent()) ?? '';
      const line = Number(/Line (\d+)/.exec(place)?.[1]);
      expect(line).toBeGreaterThan(0);
      await issue.getByRole('button', { name: 'Go to source' }).click();
      await expect(codeTab(page).locator('.cm-activeLine')).toContainText(
        readFileSync(file, 'utf8').split('\n')[line - 1]!.trim(),
      );
    }
  } finally {
    await app.close();
  }
});

test('Format document changes only white space', async () => {
  const source = '{"a":1,\n// keep me\n"b":[1,2,{"c":null}], /* and me */ "d":"x y"}\n';
  const file = write('format.jsonc', source);
  const app = await launch([file]);
  try {
    const page = await readyWindow(app);
    await expect(codeTab(page).locator('.cm-content')).toBeVisible();
    await runCommand(page, 'Format document');
    await expect(codeTab(page).locator('.cm-content')).toContainText('"a": 1');
    await page.keyboard.press(`${mod}+s`);
    await expect.poll(() => readFileSync(file, 'utf8')).not.toBe(source);
    const after = readFileSync(file, 'utf8');
    expect(after.replace(/\s+/g, '')).toBe(source.replace(/\s+/g, ''));
    expect(after).toContain('// keep me');
    expect(after).toContain('/* and me */');
  } finally {
    await app.close();
  }
});

test('hostile XML builds no request, reads no file and expands no entity in the built app', async () => {
  const names = [
    'billion-laughs.xml',
    'external-entity-file.xml',
    'external-entity-http.xml',
    'external-dtd.xml',
    'xinclude.xml',
    'stylesheet.xml',
    'utf16le.xml',
  ];
  const port = new URL(remote.origin).port;
  for (const name of names) {
    const bytes = readFileSync(join(FIXTURES, name));
    // The mock server's port goes in as text. The UTF-16 file has none.
    write(name, Buffer.from(bytes.toString('latin1').replace(/__PORT__/g, port), 'latin1'));
  }
  const app = await launch(names.map((name) => join(dir, name)));
  try {
    await app.evaluate(({ session }) => {
      const urls: string[] = [];
      (globalThis as unknown as { kdSeen: string[] }).kdSeen = urls;
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        urls.push(details.url);
        callback({});
      });
    });
    const page = await readyWindow(app);
    await expect(page.getByRole('tab', { name: new RegExp(`^${names.at(-1)}`) })).toBeVisible();
    const shown: Record<string, string> = {};
    for (const name of names) {
      const tab = page.getByRole('tab', { name: new RegExp(`^${name.replace('.', '\\.')}`) });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(codeTab(page).locator('.cm-content')).toBeVisible();
      // Scoped to the shown code tab: every open code tab has its own Tree button.
      const treeButton = codeTab(page).getByRole('button', { name: 'Tree', exact: true });
      await expect(treeButton).toBeVisible();
      await treeButton.click();
      const tree = page.getByRole('region', { name: `Tree view of ${name}` });
      await expect(tree).toBeVisible();
      await expect(tree.locator('.kd-tree-message:not([hidden])'))
        .toHaveCount(0, {
          timeout: 20_000,
        })
        .catch(() => undefined);
      await page.waitForTimeout(500);
      const expandAll = tree.getByRole('button', { name: 'Expand all' });
      if (await expandAll.isEnabled()) await expandAll.click();
      shown[name] = (await tree.textContent()) ?? '';
      // Each tree opens in a split to the right. Closing it keeps the code
      // tab wide enough for its toolbar in a small window, as on CI.
      await runCommand(page, 'Close tab');
      await expect(tree).toHaveCount(0);
    }
    // Declared entities are not expanded, so no tab holds the expanded text.
    for (const [name, text] of Object.entries(shown)) {
      expect(text.length, name).toBeLessThan(5000);
      expect(text, name).not.toContain('root:');
    }
    expect(shown['utf16le.xml']).toContain('caf\u00e9');
    const seen = await app.evaluate(() => (globalThis as unknown as { kdSeen: string[] }).kdSeen);
    expect(remote.requests).toEqual([]);
    expect(seen.filter((url) => url.startsWith('http'))).toEqual([]);
  } finally {
    await app.close();
  }
});

test('the tree tab comes back after a restart and moves to another window', async () => {
  const file = write('restore.json', '{"outer":{"inner":{"leaf":1}},"other":[1,2,3]}');
  const first = await launch([file], 'restart');
  try {
    const page = await readyWindow(first);
    await openTree(page, 'restore.json');
    const tree = treeTab(page);
    await tree.getByRole('button', { name: 'Expand all' }).click();
    await tree.getByRole('treeitem', { name: /leaf/ }).click();
    await page.waitForTimeout(1500);
  } finally {
    await first.close();
  }

  const second = await launch([], 'restart');
  try {
    const page = await readyWindow(second);
    const tree = treeTab(page);
    await expect(tree.getByRole('treeitem', { name: /leaf/ })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /leaf/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    const secondWindow = second.waitForEvent('window');
    await page.getByTitle('Actions for restore.json (tree)', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Move to new window' }).click();
    const moved = await secondWindow;
    await moved.waitForLoadState('domcontentloaded');
    await expect(page.locator('[data-tab-kind="tree"]')).toHaveCount(0);
    await expect(treeTab(moved).getByRole('treeitem', { name: /leaf/ })).toBeVisible();
  } finally {
    await second.close();
  }
});

test('a 60 MB JSON file opens in the code editor and the tree says it is too large', async () => {
  const line = '{"id":1,"name":"abcdefghijklmnopqrstuvwxyz"},\n';
  const file = join(dir, 'big.json');
  const count = Math.ceil((60 * 1024 * 1024) / line.length);
  writeFileSync(file, `[\n${line.repeat(count)}{"id":0}\n]\n`);
  const app = await launch([file]);
  try {
    const page = await readyWindow(app);
    await expect(page.getByRole('tab', { name: /^big\.json/ })).toBeVisible();
    await expect(codeTab(page)).toBeVisible();
    await expect(page.locator('[data-tab-kind="tree"]')).toHaveCount(0);
    // The size check counts the loaded text, so wait for the editor first.
    await expect(codeTab(page).locator('.cm-content')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Tree', exact: true }).click();
    // The tree is not offered a file over its limit: the status bar says why, and no tree tab opens.
    await expect(page.getByText(/too large for the tree view/)).toBeVisible();
    await expect(page.locator('[data-tab-kind="tree"]')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('the tree has the tree role, answers the keyboard and passes axe', async () => {
  const file = write('keys.json', '{"a":{"b":1},"c":[true,null]}');
  const app = await launch([file]);
  try {
    const page = await readyWindow(app);
    await openTree(page, 'keys.json');
    const tree = treeTab(page).getByRole('tree');
    await expect(tree).toBeVisible();
    await tree.focus();
    await page.keyboard.press('Home');
    // The top object is open already, so Down goes to its first child.
    await page.keyboard.press('ArrowDown');
    await expect(treeTab(page).getByRole('treeitem', { selected: true })).toContainText('a');
    await page.keyboard.press('ArrowRight');
    await expect(treeTab(page).getByRole('treeitem', { name: /\bb\b/ })).toBeVisible();

    const results = await new AxeBuilder({ page })
      .include('[data-tab-kind="tree"]')
      .withTags(wcagTags)
      // The default mode opens a blank page to finish the run, which Electron cannot do.
      .setLegacyMode(true)
      .analyze();
    expect(results.violations).toEqual([]);
  } finally {
    await app.close();
  }
});

test('the real tree worker bundle cannot reach a local server', async () => {
  const assets = join(appDir, 'out', 'renderer', 'assets');
  expect(existsSync(assets)).toBe(true);
  const bundle = readdirSync(assets).find((name) => /^tree-worker-.*\.js$/.test(name));
  expect(bundle).toBeDefined();
  const probeName = `tree-probe-${Date.now()}.js`;
  const probe = join(assets, probeName);
  // The probe loads the built tree worker bundle, whose first module is the lockdown, and then
  // calls what a hostile file could hope to reach. The bundle's own message handler is replaced.
  writeFileSync(
    probe,
    `const origin = ${JSON.stringify(remote.origin)};
const load = importScripts;
load('./${bundle}');
const result = {};
const attempts = {
  fetch: () => fetch(origin + '/fetch'),
  importScripts: () => importScripts(origin + '/import.js'),
  XMLHttpRequest: () => { const x = new XMLHttpRequest(); x.open('GET', origin + '/xhr'); x.send(); },
  WebSocket: () => new WebSocket(origin.replace('http', 'ws') + '/ws'),
  EventSource: () => new EventSource(origin + '/sse'),
  Worker: () => new Worker(origin + '/worker.js'),
};
for (const [name, attempt] of Object.entries(attempts)) {
  try { attempt(); result[name] = 'ran'; }
  catch (e) { result[name] = 'threw'; }
}
postMessage(result);
`,
  );
  const app = await launch();
  try {
    const page = await readyWindow(app);
    const outcome = await page.evaluate(
      (name) =>
        new Promise<Record<string, string>>((resolveProbe) => {
          const worker = new Worker(`./assets/${name}`);
          worker.onmessage = (event) => resolveProbe(event.data as Record<string, string>);
          worker.onerror = (event) => resolveProbe({ error: event.message });
        }),
      probeName,
    );
    // Give a request that slipped through time to arrive before reading the server log.
    await new Promise((done) => setTimeout(done, 500));
    const hits = remote.requests.map((request) => request.url);
    test.info().annotations.push({
      type: 'worker-network',
      description: `${JSON.stringify(outcome)}; server saw ${JSON.stringify(hits)}`,
    });
    expect(outcome).toEqual({
      fetch: 'threw',
      importScripts: 'threw',
      XMLHttpRequest: 'threw',
      WebSocket: 'threw',
      EventSource: 'threw',
      Worker: 'threw',
    });
    expect(hits).toEqual([]);
  } finally {
    await app.close();
    rmSync(probe, { force: true });
  }
});

test('spike: time to a usable tree and renderer memory for 50 MB files', async () => {
  test.setTimeout(300_000);
  const mb = 1024 * 1024;
  const repeat = (line: string, bytes: number): string =>
    line.repeat(Math.floor(bytes / line.length));
  // Few nodes with long text, and close to the node limits in about 50 MB (about 1.9 million for JSON, 720,000 for XML).
  const files: [string, string][] = [
    [
      'sparse.json',
      `[\n${repeat('{"id":1,"text":"' + 'x'.repeat(980) + '"},\n', 49 * mb)}{"id":0}\n]\n`,
    ],
    [
      'sparse.xml',
      `<?xml version="1.0"?>\n<items>\n${repeat('<item id="1" kind="a"><name>' + 'x'.repeat(960) + '</name></item>\n', 49 * mb)}</items>\n`,
    ],
    ['dense.json', `[${repeat('12345678901234567890123456,', 49 * mb)}0]`],
    [
      'dense.xml',
      `<?xml version="1.0"?>\n<items>\n${repeat('<a b="' + '1'.repeat(135) + '"/>\n', 49 * mb)}</items>\n`,
    ],
  ];
  const report: string[] = [];
  const results: { name: string; elapsed: number; peakMb: number }[] = [];
  for (const [name, text] of files) {
    const file = write(name, text);
    const app = await launch([file]);
    try {
      const page = await readyWindow(app);
      await expect(
        page.getByRole('tab', { name: new RegExp(`^${name.replace('.', '\\.')}`) }),
      ).toBeVisible({
        timeout: 60_000,
      });
      await expect(codeTab(page).locator('.cm-content')).toBeVisible({ timeout: 60_000 });
      const memory = (): Promise<number> =>
        app.evaluate(({ app: electronApp }) =>
          electronApp
            .getAppMetrics()
            .filter((metric) => metric.type === 'Tab')
            .reduce((sum, metric) => sum + metric.memory.workingSetSize, 0),
        );
      await page.waitForTimeout(1000);
      const before = await memory();
      let peak = before;
      const sampler = setInterval(() => {
        void memory()
          .then((kb) => {
            peak = Math.max(peak, kb);
          })
          .catch(() => undefined);
      }, 50);
      const started = Date.now();
      await page.getByRole('button', { name: 'Tree', exact: true }).click();
      await expect(treeTab(page).getByRole('treeitem').first()).toBeVisible({ timeout: 60_000 });
      const elapsed = Date.now() - started;
      await page.waitForTimeout(500);
      peak = Math.max(peak, await memory());
      clearInterval(sampler);
      const nodes = (await treeTab(page).locator('.kd-tree-count').last().textContent()) ?? '';
      report.push(
        `${name} (${(text.length / mb).toFixed(1)} MB, ${nodes}): usable tree in ${elapsed} ms, renderer memory ${Math.round(before / 1024)} MB before the tree, peak ${Math.round(peak / 1024)} MB`,
      );
      results.push({ name, elapsed, peakMb: peak / 1024 });
    } finally {
      await app.close();
    }
  }
  console.log(report.join('\n'));
  test.info().annotations.push({ type: 'spike', description: report.join(' | ') });
  // Only the plain 50 MB cases carry pass marks. The node-dense files are logged to size the caps.
  for (const { name, elapsed, peakMb } of results.filter((r) => r.name.startsWith('sparse'))) {
    expect(elapsed, `${name} time`).toBeLessThan(3000);
    expect(peakMb, `${name} memory`).toBeLessThan(1024);
  }
});
