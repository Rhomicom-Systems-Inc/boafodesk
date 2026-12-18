import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

/**
 * M1 acceptance checks from the development plan, run against the built app
 * (run `pnpm build` first). File dialogs are replaced in main so the tests
 * can open files without a person clicking.
 */

const appDir = resolve(__dirname, '..');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

interface BoafodeskWindow {
  boafodesk: {
    invoke(channel: string, request?: unknown): Promise<unknown>;
  };
}

function launch(userData: string): Promise<ElectronApplication> {
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
}

/** Makes the next open dialog in main pick `path`. */
async function answerOpenDialog(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (() =>
      Promise.resolve({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
  }, path);
}

/** Opens `path` in `page`'s window through the Open command and its keybinding. */
async function openFile(app: ElectronApplication, page: Page, path: string): Promise<void> {
  await answerOpenDialog(app, path);
  await page.bringToFront();
  await page.locator('body').focus();
  await page.keyboard.press(`${mod}+o`);
}

function tabNamed(page: Page, name: string) {
  return page.getByRole('tab', { name: new RegExp(`^${name.replace('.', '\\.')}`) });
}

/**
 * The whole text of the visible CodeMirror editor in a tab of `kind`, read
 * from the editor state through the node CodeMirror tags with its view.
 */
async function editorText(page: Page, kind: string): Promise<string> {
  return page
    .locator(`[data-tab-kind="${kind}"] .cm-content`)
    .filter({ visible: true })
    .first()
    .evaluate((el) => {
      const tile = (
        el as unknown as {
          cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } };
        }
      ).cmTile;
      const view = tile?.root?.view;
      if (!view) throw new Error('No CodeMirror view on this element');
      return view.state.doc.toString();
    });
}

async function editAtEnd(page: Page, editor: string, text: string): Promise<void> {
  const content = page.locator(`${editor} .cm-content`).first();
  await content.click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type(text);
}

async function windowWithTab(app: ElectronApplication, name: string): Promise<Page> {
  for (const page of app.windows()) {
    if ((await tabNamed(page, name).count()) > 0) return page;
  }
  throw new Error(`No window shows ${name}`);
}

let dir: string;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'boafodesk-accept-'));
});

test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('a 50 MB log shows its first lines in under 3 seconds', async () => {
  test.setTimeout(120_000);
  const line = 'INFO 2026-12-07T10:00:00Z service=api request handled in 12 ms id=';
  const lines: string[] = [];
  let size = 0;
  for (let i = 0; size < 50 * 1024 * 1024; i++) {
    const text = `${line}${i}\n`;
    lines.push(text);
    size += text.length;
  }
  const path = join(dir, 'big.log');
  writeFileSync(path, lines.join(''));

  const app = await launch(join(dir, 'user'));
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('button', { name: 'New Markdown tab' })).toBeVisible();
    await answerOpenDialog(app, path);
    await page.locator('body').focus();
    const started = Date.now();
    await page.keyboard.press(`${mod}+o`);
    await expect(page.locator('[data-tab-kind="code"] .cm-content')).toContainText(`${line}0`, {
      timeout: 10_000,
    });
    const elapsed = Date.now() - started;
    console.log(`50 MB log: first content after ${elapsed} ms`);
    expect(elapsed).toBeLessThan(3000);
  } finally {
    await app.close();
  }
});

test('unsaved edits in 3 tabs across 2 windows come back byte for byte', async () => {
  test.setTimeout(180_000);
  const files = {
    'notes.md': '﻿# Notes\r\n\r\nFirst paragraph with *emphasis*.\r\n',
    'main.ts': 'export const answer = 42;\n',
    'server.log': 'start\nready\n',
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const userData = join(dir, 'user');

  let app = await launch(userData);
  const before: Record<string, string> = {};
  try {
    const first = await app.firstWindow();
    await first.waitForLoadState('domcontentloaded');
    await expect(first.getByRole('button', { name: 'New Markdown tab' })).toBeVisible();

    await openFile(app, first, join(dir, 'notes.md'));
    await expect(tabNamed(first, 'notes.md')).toHaveAttribute('aria-selected', 'true');
    // The tab is selected a moment before its editor is rendered. A toggle pressed
    // in that gap has no editor to act on, so wait for the live editor first.
    await expect(
      first.locator('[data-tab-kind="markdown"]').getByRole('heading', { name: 'Notes' }),
    ).toBeVisible();
    await first.keyboard.press(`${mod}+/`);
    await expect(first.locator('[data-tab-kind="markdown"] .cm-content')).toBeVisible();
    await editAtEnd(first, '[data-tab-kind="markdown"]', 'Added in source mode.');
    await expect(
      tabNamed(first, 'notes.md').getByRole('img', { name: 'Unsaved changes' }),
    ).toBeVisible();
    before['notes.md'] = await editorText(first, 'markdown');

    await openFile(app, first, join(dir, 'main.ts'));
    await expect(tabNamed(first, 'main.ts')).toHaveAttribute('aria-selected', 'true');
    await editAtEnd(first, '[data-tab-kind="code"]', 'export const other = 7;');
    await expect(
      tabNamed(first, 'main.ts').getByRole('img', { name: 'Unsaved changes' }),
    ).toBeVisible();
    before['main.ts'] = await editorText(first, 'code');

    const secondPromise = app.waitForEvent('window');
    await first.evaluate(() =>
      (window as unknown as BoafodeskWindow).boafodesk.invoke('window:create', {}),
    );
    const second = await secondPromise;
    await second.waitForLoadState('domcontentloaded');
    await expect(second.getByRole('button', { name: 'New Markdown tab' })).toBeVisible();
    await openFile(app, second, join(dir, 'server.log'));
    await expect(tabNamed(second, 'server.log')).toHaveAttribute('aria-selected', 'true');
    await editAtEnd(second, '[data-tab-kind="code"]', 'stopped with ünïcode ✓');
    await expect(
      tabNamed(second, 'server.log').getByRole('img', { name: 'Unsaved changes' }),
    ).toBeVisible();
    before['server.log'] = await editorText(second, 'code');

    expect(before['notes.md']).toBe(
      '# Notes\n\nFirst paragraph with *emphasis*.\nAdded in source mode.',
    );
    expect(before['main.ts']).toBe('export const answer = 42;\nexport const other = 7;');
    expect(before['server.log']).toBe('start\nready\nstopped with ünïcode ✓');
  } finally {
    await app.close();
  }

  // Nothing was saved: the files on disk are unchanged.
  for (const [name, text] of Object.entries(files)) {
    expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
  }

  app = await launch(userData);
  try {
    await app.firstWindow();
    await expect.poll(() => app.windows().length, { timeout: 20_000 }).toBe(2);
    for (const page of app.windows()) await page.waitForLoadState('domcontentloaded');
    const restoredFirst = await windowWithTab(app, 'notes.md');
    const restoredSecond = await windowWithTab(app, 'server.log');
    expect(restoredFirst).not.toBe(restoredSecond);

    const after: Record<string, string> = {};
    for (const [page, name, kind] of [
      [restoredFirst, 'notes.md', 'markdown'],
      [restoredFirst, 'main.ts', 'code'],
      [restoredSecond, 'server.log', 'code'],
    ] as const) {
      const tab = tabNamed(page, name);
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(tab.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();
      const content = page.locator(`[data-tab-kind="${kind}"] .cm-content`).first();
      await expect(content).toBeVisible();
      await content.click();
      after[name] = await editorText(page, kind);
    }
    expect(after).toEqual(before);

    // Saving keeps the BOM and CRLF line endings of the Markdown file.
    const notes = tabNamed(restoredFirst, 'notes.md');
    await notes.click();
    await restoredFirst.locator('[data-tab-kind="markdown"] .cm-content').first().click();
    await restoredFirst.keyboard.press(`${mod}+s`);
    await expect(notes.getByRole('img', { name: 'Unsaved changes' })).toHaveCount(0);
    const saved = readFileSync(join(dir, 'notes.md'));
    expect(saved.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const savedText = saved.subarray(3).toString('utf8');
    expect(savedText).toContain('Added in source mode.');
    expect(savedText.replace(/\r\n/g, '')).not.toContain('\n');
    expect(savedText.replace(/\r\n/g, '\n')).toBe(before['notes.md']);
  } finally {
    await app.close();
  }
});

test('an outside edit to an open file shows the reload prompt', async () => {
  test.setTimeout(60_000);
  const codePath = join(dir, 'config.json');
  const mdPath = join(dir, 'readme.md');
  writeFileSync(codePath, '{ "a": 1 }\n');
  writeFileSync(mdPath, '# Readme\n\nText.\n');
  const app = await launch(join(dir, 'user'));
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('button', { name: 'New Markdown tab' })).toBeVisible();

    await openFile(app, page, codePath);
    await expect(page.locator('[data-tab-kind="code"] .cm-content')).toContainText('"a": 1');
    await page.waitForTimeout(500);
    writeFileSync(codePath, '{ "a": 2 }\n');
    const codeAlert = page.locator('[data-tab-kind="code"] [role="alert"]');
    await expect(codeAlert).toBeVisible({ timeout: 10_000 });
    await codeAlert.getByRole('button', { name: 'Reload' }).click();
    await expect(page.locator('[data-tab-kind="code"] .cm-content')).toContainText('"a": 2');

    await openFile(app, page, mdPath);
    await expect(tabNamed(page, 'readme.md')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-tab-kind="markdown"]').getByText('Text.')).toBeVisible();
    await page.waitForTimeout(500);
    writeFileSync(mdPath, '# Readme\n\nChanged outside.\n');
    const mdAlert = page.locator('[data-tab-kind="markdown"] [role="alert"]');
    await expect(mdAlert).toBeVisible({ timeout: 10_000 });
    await mdAlert.getByRole('button', { name: 'Reload' }).click();
    await expect(
      page.locator('[data-tab-kind="markdown"]').getByText('Changed outside.'),
    ).toBeVisible();
  } finally {
    await app.close();
  }
});

test('live mode focus border spans the full pane like source mode across scroll and widths', async () => {
  test.setTimeout(60_000);
  const longDoc = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} with sample text.`).join(
    '\n\n',
  );
  const mdPath = join(dir, 'focus-border.md');
  writeFileSync(mdPath, longDoc);
  const app = await launch(join(dir, 'user'));
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('button', { name: 'New Markdown tab' })).toBeVisible();

    await openFile(app, page, mdPath);
    const mdTab = page.locator('[data-tab-kind="markdown"]:visible');
    const scroller = mdTab.locator('.kd-md-scroller');
    const prose = mdTab.locator('.ProseMirror');
    await expect(prose).toBeVisible();
    await prose.click();

    const liveFocus = await mdTab.evaluate((tab) => {
      const s = tab.querySelector('.kd-md-scroller')!;
      const p = tab.querySelector('.ProseMirror')!;
      const ss = getComputedStyle(s);
      const ps = getComputedStyle(p);
      const sRect = s.getBoundingClientRect();
      return {
        scrollerOutlineStyle: ss.outlineStyle,
        scrollerOutlineWidth: ss.outlineWidth,
        scrollerOutlineColor: ss.outlineColor,
        scrollerWidth: sRect.width,
        scrollerTop: sRect.top,
        scrollerHeight: sRect.height,
        proseOutlineStyle: ps.outlineStyle,
      };
    });
    expect(liveFocus.scrollerOutlineStyle).toBe('solid');
    expect(liveFocus.scrollerOutlineWidth).toBe('2px');
    expect(liveFocus.scrollerWidth).toBeGreaterThan(900);
    expect(liveFocus.proseOutlineStyle).toBe('none');

    // Toggle to source mode and verify matching full-pane outline dimensions and style.
    await page.keyboard.press(`${mod}+/`);
    const cmFocused = mdTab.locator('.cm-editor.cm-focused');
    await expect(cmFocused).toBeVisible();
    const sourceFocus = await cmFocused.evaluate((el) => {
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        outlineColor: cs.outlineColor,
        width: rect.width,
      };
    });
    expect(sourceFocus.outlineStyle).toBe(liveFocus.scrollerOutlineStyle);
    expect(sourceFocus.outlineWidth).toBe(liveFocus.scrollerOutlineWidth);
    expect(sourceFocus.outlineColor).toBe(liveFocus.scrollerOutlineColor);
    expect(Math.abs(sourceFocus.width - liveFocus.scrollerWidth)).toBeLessThanOrEqual(2);

    // Toggle back to live mode, scroll, and click empty margin to focus end.
    await page.keyboard.press(`${mod}+/`);
    await expect(prose).toBeVisible();
    const scrollInfo = await scroller.evaluate((el) => {
      el.scrollTop = 120;
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width - 20, y: rect.top + 80 };
    });
    await page.mouse.click(scrollInfo.x, scrollInfo.y);
    const afterMarginClick = await scroller.evaluate((el) => {
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        top: rect.top,
        height: rect.height,
        scrollTop: el.scrollTop,
      };
    });
    expect(afterMarginClick.outlineStyle).toBe('solid');
    expect(afterMarginClick.outlineWidth).toBe('2px');
    expect(afterMarginClick.top).toBe(liveFocus.scrollerTop);
    expect(afterMarginClick.height).toBe(liveFocus.scrollerHeight);

    // Narrow pane (< 820 px) still shows the 2 px outline on .kd-md-scroller.
    await page.setViewportSize({ width: 640, height: 720 });
    await prose.click();
    const narrowStyle = await scroller.evaluate((el) => ({
      outlineStyle: getComputedStyle(el).outlineStyle,
      outlineWidth: getComputedStyle(el).outlineWidth,
    }));
    expect(narrowStyle).toEqual({ outlineStyle: 'solid', outlineWidth: '2px' });
  } finally {
    await app.close();
  }
});
