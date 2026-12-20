import { execFileSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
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
import { pngFixture, writeSparseFile } from './viewer-fixtures';

/**
 * M5.16 checks for the binary view. They run against the built app. Large
 * files are made sparse in a temporary folder at test time and deleted after,
 * so they take almost no disk space and are never committed.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
/** Where the hex pattern and the UTF-16 text sit: each across a 1 MB search chunk edge. */
const HEX_AT = MB - 2;
const UTF16_AT = 2 * MB - 4;

let dir: string;
let userData: string;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'boafodesk-binary-'));
  userData = join(dir, 'user');
});

test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function launch(): Promise<ElectronApplication> {
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
}

async function readyWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /^Open file/ }).first()).toBeVisible();
  return page;
}

async function answerOpenDialog(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: picked })) as typeof dialog.showOpenDialog;
  }, paths);
}

/** Clicks the application menu item `id` as if in the first window. */
async function clickMenuItem(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`No menu item ${itemId}`);
    const win = BrowserWindow.getAllWindows()[0];
    (item.click as (event: unknown, win: unknown, contents: unknown) => void)(
      {},
      win,
      win?.webContents,
    );
  }, id);
}

async function openFiles(app: ElectronApplication, paths: string[]): Promise<void> {
  await answerOpenDialog(app, paths);
  await clickMenuItem(app, 'open-file');
}

const view = (page: Page) => page.locator('.kd-binary:visible');
const rows = (page: Page) => view(page).locator('.kd-binary-row .kd-binary-offset');
const note = (page: Page) => view(page).locator('.kd-binary-note');

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface Files {
  readonly folder: string;
  /** Name, path and the status bar reason each opens with. */
  readonly cases: { name: string; path: string; reason: RegExp; mode: 'Hex' | 'Text' }[];
}

/** The files no other tab can show: binary content, too large for the editor, too large for a viewer. */
function writeRefusedFiles(): Files {
  const folder = join(dir, 'files');
  mkdirSync(folder);
  const at = (name: string) => join(folder, name);
  writeFileSync(at('photo.txt'), pngFixture());
  const nul = Buffer.from('plain text until here\n'.repeat(50), 'utf8');
  nul[600] = 0;
  writeFileSync(at('notes.txt'), nul);
  writeSparseFile(at('big.log'), 600 * MB, Buffer.from('a log line\n'.repeat(1000), 'utf8'));
  writeSparseFile(at('huge.png'), 70 * MB, pngFixture());
  writeSparseFile(at('huge.pdf'), 300 * MB, Buffer.from('%PDF-1.7\n', 'latin1'));
  const looksBinary = (name: string) =>
    new RegExp(`${escaped(name)} looks binary, so it opened in the binary view`);
  const overLimit = (name: string, limit: string) =>
    new RegExp(
      `${escaped(name)} is over the ${limit} limit of .* tabs, so it opened in the binary view`,
    );
  return {
    folder,
    cases: [
      { name: 'photo.txt', path: at('photo.txt'), reason: looksBinary('photo.txt'), mode: 'Hex' },
      { name: 'notes.txt', path: at('notes.txt'), reason: looksBinary('notes.txt'), mode: 'Hex' },
      {
        name: 'big.log',
        path: at('big.log'),
        reason: overLimit('big.log', '512 MB'),
        mode: 'Text',
      },
      {
        name: 'huge.png',
        path: at('huge.png'),
        reason: overLimit('huge.png', '64 MB'),
        mode: 'Hex',
      },
      {
        name: 'huge.pdf',
        path: at('huge.pdf'),
        reason: overLimit('huge.pdf', '256 MB'),
        mode: 'Hex',
      },
    ],
  };
}

/**
 * A 4 GB sparse file with a hex pattern and UTF-16 text each placed across a
 * 1 MB chunk edge. Windows marks it sparse with fsutil first. If the file
 * cannot be made in 30 seconds, it is 1 GB instead.
 */
function writeLargeFile(path: string): number {
  const started = Date.now();
  const fd = openSync(path, 'w');
  closeSync(fd);
  if (process.platform === 'win32') execFileSync('fsutil', ['sparse', 'setflag', path]);
  const handle = openSync(path, 'r+');
  try {
    writeSync(handle, Buffer.from([0xde, 0xad, 0xbe, 0xef]), 0, 4, HEX_AT);
    writeSync(handle, Buffer.from('Boafo', 'utf16le'), 0, 10, UTF16_AT);
  } finally {
    closeSync(handle);
  }
  let size = 4 * GB;
  truncateSync(path, size);
  if (Date.now() - started > 30_000) {
    size = GB;
    truncateSync(path, size);
  }
  return size;
}

async function rendererMemoryMb(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const pid = BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId();
    const metric = electronApp.getAppMetrics().find((entry) => entry.pid === pid);
    return Math.round((metric?.memory.workingSetSize ?? 0) / 1024);
  });
}

/** Times a cheap IPC round trip from the renderer, in milliseconds. */
function ipcRoundTrip(page: Page, path: string): Promise<number> {
  return page.evaluate(async (file) => {
    const api = (
      window as unknown as {
        boafodesk: { invoke(channel: string, request: unknown): Promise<unknown> };
      }
    ).boafodesk;
    const start = performance.now();
    await api.invoke('file:stat', { path: file });
    return performance.now() - start;
  }, path);
}

test('files no other tab can show open in the binary view from Open file and the file tree, and come back after a restart', async () => {
  const files = writeRefusedFiles();
  let app = await launch();
  try {
    const page = await readyWindow(app);
    for (const file of files.cases) {
      await openFiles(app, [file.path]);
      await expect(page.getByText(file.reason)).toBeVisible();
      await expect(
        page.getByRole('tab', { name: new RegExp(`^${escaped(file.name)}`) }),
      ).toBeVisible();
      await expect(view(page)).toBeVisible();
      await expect(rows(page).first()).toHaveText('00000000');
      await expect(
        view(page).getByRole('button', { name: file.mode, exact: true }),
      ).toHaveAttribute('aria-pressed', 'true');
    }
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    await expect(page.locator('.kd-image, .kd-pdf')).toHaveCount(0);

    const results = await new AxeBuilder({ page })
      .include('.kd-binary')
      .withTags(wcagTags)
      .setLegacyMode(true)
      .analyze();
    expect(results.violations).toEqual([]);

    for (let i = 0; i < files.cases.length; i += 1) await clickMenuItem(app, 'close-tab');
    await expect(page.locator('.kd-binary')).toHaveCount(0);

    await answerOpenDialog(app, [files.folder]);
    await page.getByRole('button', { name: 'Add folder', exact: true }).click();
    await page.getByRole('treeitem', { name: 'files', exact: true }).click();
    for (const file of files.cases) {
      // Double-click, so each file gets a tab of its own.
      await page.getByRole('treeitem', { name: file.name, exact: true }).dblclick();
      await expect(page.getByText(file.reason)).toBeVisible();
      await expect(view(page)).toBeVisible();
      await expect(rows(page).first()).toHaveText('00000000');
    }
    await expect(page.locator('.cm-editor')).toHaveCount(0);

    // A position to come back to.
    await page.getByRole('tab', { name: /^big\.log/ }).click();
    await expect(page.getByRole('group', { name: 'Bytes of big.log' })).toBeVisible();
    await view(page).getByRole('textbox', { name: 'Go to offset' }).fill('0x100000');
    await page.keyboard.press('Enter');
    await expect(rows(page).first()).toHaveText('00100000');
  } finally {
    await app.close();
  }

  app = await launch();
  try {
    const page = await readyWindow(app);
    for (const file of files.cases) {
      await expect(
        page.getByRole('tab', { name: new RegExp(`^${escaped(file.name)}`) }),
      ).toBeVisible();
    }
    await page.getByRole('tab', { name: /^big\.log/ }).click();
    await expect(page.getByRole('group', { name: 'Bytes of big.log' })).toBeVisible();
    await expect(rows(page).first()).toHaveText('00100000');
    await expect(view(page).getByRole('button', { name: 'Text', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('.cm-editor')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a restored text tab whose file became binary offers the binary view and saves nothing', async () => {
  const path = join(dir, 'later.txt');
  writeFileSync(path, 'text for now\n');
  let app = await launch();
  try {
    const page = await readyWindow(app);
    await openFiles(app, [path]);
    await expect(page.locator('.cm-editor')).toBeVisible();
  } finally {
    await app.close();
  }
  writeFileSync(path, pngFixture());
  const before = readFileSync(path);
  app = await launch();
  try {
    const page = await readyWindow(app);
    await expect(
      page.getByText('This file looks binary, so it is not opened as text.'),
    ).toBeVisible();
    await clickMenuItem(app, 'save');
    await page.getByRole('button', { name: 'Open in binary view' }).click();
    await expect(view(page)).toBeVisible();
    await expect(rows(page).first()).toHaveText('00000000');
    expect(readFileSync(path).equals(before)).toBe(true);
  } finally {
    await app.close();
  }
});

test('a 4 GB file opens fast, reaches its last row, and finds patterns across chunk edges', async () => {
  test.setTimeout(180_000);
  const path = join(dir, 'disk.img');
  const size = writeLargeFile(path);
  const lastRow = (size - 16).toString(16).toUpperCase().padStart(8, '0');
  const app = await launch();
  try {
    const page = await readyWindow(app);
    const started = Date.now();
    await openFiles(app, [path]);
    await expect(rows(page).first()).toHaveText('00000000');
    const firstRowsMs = Date.now() - started;

    // Go to offset reaches the last row.
    const offsetBox = view(page).getByRole('textbox', { name: 'Go to offset' });
    await offsetBox.fill(String(size + 100));
    await page.keyboard.press('Enter');
    await expect(rows(page).last()).toHaveText(lastRow);
    await expect(note(page)).toContainText('past the end');
    await page.keyboard.press(`${mod}+Home`);
    await expect(rows(page).first()).toHaveText('00000000');

    // Dragging the scroll bar's thumb to the bottom reaches the last row too.
    // The drag ends inside the window: a CI screen can be smaller than it.
    const viewport = view(page).locator('.kd-binary-viewport');
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
    const box = (await viewport.boundingBox())!;
    const x = box.x + box.width - 5;
    await page.mouse.move(x, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(x, box.y + box.height / 2, { steps: 5 });
    await page.mouse.move(x, box.y + box.height - 2, { steps: 5 });
    await page.mouse.up();
    await expect(rows(page).last()).toHaveText(lastRow);
    // The wheel scrolls back only with the pointer over the rows.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 20; i += 1) await page.mouse.wheel(0, -400);
    await expect(rows(page).first()).not.toHaveText(lastRow);
    await view(page).locator('.kd-binary-viewport').focus();
    await page.keyboard.press(`${mod}+Home`);
    await expect(rows(page).first()).toHaveText('00000000');
    // Measures what the view holds on to, not garbage that has not been collected yet.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');
    await page.waitForTimeout(500);
    const memoryMb = await rendererMemoryMb(app);

    // Hex, then UTF-16 text, each across a 1 MB chunk edge.
    const pattern = view(page).getByRole('searchbox', { name: 'Bytes or text to find' });
    await pattern.fill('DE AD BE EF');
    await page.keyboard.press('Enter');
    await expect(note(page)).toHaveText(`Found at offset 0x${HEX_AT.toString(16).toUpperCase()}.`);
    await view(page).getByLabel('Encoding').selectOption('utf-16le');
    await view(page).getByLabel('Find as').selectOption('text');
    await pattern.fill('Boafo');
    await page.keyboard.press('Enter');
    await expect(note(page)).toHaveText(
      `Found at offset 0x${UTF16_AT.toString(16).toUpperCase()}.`,
    );

    // A search to the end of the file: other IPC keeps answering, and cancel stops it.
    await pattern.fill('nowhere in this file');
    const idle = await ipcRoundTrip(page, path);
    await page.keyboard.press('Enter');
    await expect(note(page)).toContainText('Searching');
    const delays: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      delays.push(await ipcRoundTrip(page, path));
      await page.waitForTimeout(30);
    }
    const stillRunning = (await note(page).textContent())?.startsWith('Searching') === true;
    const cancelStart = Date.now();
    await view(page).getByRole('button', { name: 'Cancel search' }).click();
    await expect(note(page)).toHaveText(stillRunning ? 'Search cancelled.' : /./);
    const cancelMs = Date.now() - cancelStart;

    console.log(
      `[spike] file ${size / GB} GB: first rows ${firstRowsMs} ms, renderer memory ${memoryMb} MB, ` +
        `cancel ${cancelMs} ms (search still running: ${stillRunning}), IPC idle ${idle.toFixed(1)} ms, ` +
        `IPC during search max ${Math.max(...delays).toFixed(1)} ms over ${delays.length} calls`,
    );
    expect(firstRowsMs).toBeLessThan(1000);
    expect(memoryMb).toBeLessThan(300);
    expect(cancelMs).toBeLessThan(1000);
  } finally {
    await app.close();
  }
});

test('closing a tab ends its search', async () => {
  const path = join(dir, 'disk.img');
  writeLargeFile(path);
  const app = await launch();
  try {
    const page = await readyWindow(app);
    await openFiles(app, [path]);
    await expect(rows(page).first()).toHaveText('00000000');
    await page.evaluate(() => {
      const scope = window as unknown as {
        boafodesk: { on(channel: string, listener: (payload: unknown) => void): () => void };
        kdEvents: { at: number; type: string }[];
      };
      scope.kdEvents = [];
      scope.boafodesk.on('viewer:bytes:search:event', (payload) => {
        const event = (payload as { event: { type: string } }).event;
        scope.kdEvents.push({ at: performance.now(), type: event.type });
      });
    });
    await view(page)
      .getByRole('searchbox', { name: 'Bytes or text to find' })
      .fill('01 02 03 04 05');
    await page.keyboard.press('Enter');
    await expect(note(page)).toContainText('Searching');
    const closedAt = await page.evaluate(() => performance.now());
    await clickMenuItem(app, 'close-tab');
    await expect(page.locator('.kd-binary')).toHaveCount(0);
    await page.waitForTimeout(1500);
    const late = await page.evaluate(
      (since) =>
        (window as unknown as { kdEvents: { at: number; type: string }[] }).kdEvents.filter(
          (event) => event.at > since + 300 && event.type === 'progress',
        ),
      closedAt,
    );
    expect(late).toEqual([]);
  } finally {
    await app.close();
  }
});

test('the binary tab has no edit, Save or Save as, and Save all skips it', async () => {
  const binary = join(dir, 'data.bin');
  const text = join(dir, 'notes.txt');
  writeFileSync(binary, Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
  writeFileSync(text, 'one\n');
  const before = statSync(binary).mtimeMs;
  const app = await launch();
  try {
    await app.evaluate(({ dialog }) => {
      const scope = globalThis as unknown as { kdSaveDialogs: number };
      scope.kdSaveDialogs = 0;
      dialog.showSaveDialog = (() => {
        scope.kdSaveDialogs += 1;
        return Promise.resolve({ canceled: true, filePath: '' });
      }) as typeof dialog.showSaveDialog;
    });
    const page = await readyWindow(app);
    await openFiles(app, [text]);
    const editor = page.locator('.cm-content').filter({ visible: true }).first();
    await editor.click();
    await page.keyboard.press(`${mod}+End`);
    await page.keyboard.type('edited');

    await openFiles(app, [binary]);
    await expect(view(page)).toBeVisible();
    await view(page).locator('.kd-binary-viewport').focus();
    await page.keyboard.type('zz');
    await page.keyboard.press('Delete');
    await clickMenuItem(app, 'save');
    await clickMenuItem(app, 'save-as');
    await clickMenuItem(app, 'save-all');
    await expect.poll(() => readFileSync(text, 'utf8')).toBe('one\nedited');
    expect(statSync(binary).mtimeMs).toBe(before);
    expect(readFileSync(binary)).toEqual(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
    expect(
      await app.evaluate(() => (globalThis as unknown as { kdSaveDialogs: number }).kdSaveDialogs),
    ).toBe(0);
    await expect(view(page).getByRole('button', { name: /save|edit/i })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a file truncated while open shows the Reload bar and no error', async () => {
  const path = join(dir, 'grow.bin');
  writeFileSync(path, Buffer.alloc(100_000, 0));
  const app = await launch();
  try {
    const page = await readyWindow(app);
    await openFiles(app, [path]);
    await expect(rows(page).first()).toHaveText('00000000');
    await view(page).getByRole('textbox', { name: 'Go to offset' }).fill('200000');
    await page.keyboard.press('Enter');
    await expect(rows(page).last()).toHaveText('00018690');
    truncateSync(path, 10_000);
    const bar = view(page).locator('.kd-binary-bar');
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('This file changed on disk.');
    await expect(note(page)).not.toContainText(/could not|stopped/i);
    await bar.getByRole('button', { name: 'Reload' }).click();
    await expect(bar).toBeHidden();
    await expect(rows(page).last()).toHaveText('00002700');
  } finally {
    await app.close();
  }
});

test('a binary tab moves to another window at its offset', async () => {
  const path = join(dir, 'move.bin');
  writeFileSync(path, Buffer.alloc(64 * 1024, 0));
  const app = await launch();
  try {
    const page = await readyWindow(app);
    await openFiles(app, [path]);
    await view(page).getByRole('textbox', { name: 'Go to offset' }).fill('0x4000');
    await page.keyboard.press('Enter');
    await expect(rows(page).first()).toHaveText('00004000');
    const secondPromise = app.waitForEvent('window');
    await page.getByTitle('Actions for move.bin', { exact: true }).click();
    await page.getByRole('menuitem', { name: 'Move to new window' }).click();
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    await expect(page.locator('.kd-binary')).toHaveCount(0);
    await expect(view(second).locator('.kd-binary-row .kd-binary-offset').first()).toHaveText(
      '00004000',
    );
  } finally {
    await app.close();
  }
});
