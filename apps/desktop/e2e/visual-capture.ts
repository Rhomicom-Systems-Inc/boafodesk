import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type Page } from '@playwright/test';

const THEMES = [
  { id: 'classic-dark', name: 'Classic Dark' },
  { id: 'classic-light', name: 'Classic Light' },
  { id: 'kente-night', name: 'Kente Night' },
  { id: 'dusk-glass', name: 'Dusk Glass' },
  { id: 'frost-glass', name: 'Frost Glass' },
  { id: 'emerald-glass', name: 'Emerald Glass' },
] as const;

const currentDir = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(currentDir, '..');
const repoRoot = resolve(appDir, '../..');
const outputDir = join(repoRoot, 'output', 'visual-capture');

function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolveFrame) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
      }),
  );
}

async function main(): Promise<void> {
  mkdirSync(outputDir, { recursive: true });
  const userData = mkdtempSync(join(tmpdir(), 'boafodesk-visual-'));
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    cwd: appDir,
    env: cleanEnv(),
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1280, height: 800 });

    const toolbar = page.getByRole('toolbar', { name: 'Workbench' });
    await toolbar.getByRole('button', { name: 'Open settings', exact: true }).waitFor();

    // Build a representative multi-tab workspace: Speed (startup), Markdown, IP Scanner, Settings.
    await page.locator('[data-tab-kind="dashboard"]').first().waitFor();
    await toolbar.getByRole('button', { name: 'New', exact: true }).click();
    await page
      .getByRole('menu', { name: 'New tab' })
      .getByRole('menuitem', { name: 'Markdown', exact: true })
      .click();
    await page.locator('[data-tab-kind="markdown"]:visible').waitFor();
    await toolbar.getByRole('button', { name: 'New', exact: true }).click();
    await page
      .getByRole('menu', { name: 'New tab' })
      .getByRole('menuitem', { name: 'IP Scanner', exact: true })
      .click();
    await page.locator('[data-tab-kind="scanner"]:visible').waitFor();
    await toolbar.getByRole('button', { name: 'Open settings', exact: true }).click();
    const settings = page.locator('[data-tab-kind="settings"]:visible');
    await settings.waitFor();

    for (const theme of THEMES) {
      await settings.getByRole('radio', { name: new RegExp(`^${theme.name}`) }).check();
      await page.waitForFunction(
        (id) => document.documentElement.dataset['theme'] === id,
        theme.id,
      );
      await settle(page);

      const targetPath = join(outputDir, `${theme.id}.png`);
      await page.screenshot({ path: targetPath });
      console.log(`Captured ${theme.id} -> ${targetPath}`);
    }
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error: unknown) => {
  console.error('visual-capture failed:', error);
  process.exit(1);
});
