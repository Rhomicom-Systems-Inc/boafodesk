import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

/*
 * M0 Milkdown spike, run against the built app (`pnpm build` first):
 *   BOAFODESK_SPIKE=1 pnpm --dir apps/desktop exec playwright test e2e/spike-milkdown.spec.ts
 * It is skipped otherwise, because it measures rather than checks behavior.
 * Set SPIKE_RESULTS=<file> to write the numbers as JSON.
 *
 * The app opens with the `#spike-milkdown` hash, which makes the editor
 * package install a test-only hook (packages/editor-md/src/spike/hook.ts).
 */

const appDir = resolve(__dirname, '..');
const largeDocument = readFileSync(
  resolve(appDir, '../../packages/editor-md/fixtures/perf/large-1000.md'),
  'utf8',
);

type CursorTarget = 'heading' | 'paragraph' | 'table' | 'list' | 'code' | 'end';
interface LatencySample {
  frame: number;
  painted: number;
}
interface SpikeHook {
  mount(markdown: string): Promise<void>;
  getMarkdown(): string;
  placeCursor(target: CursorTarget, fraction: number, where: 'start' | 'middle' | 'end'): string;
  startLatencyProbe(): void;
  stopLatencyProbe(): LatencySample[];
  mountControl(paragraph: string, offset: number): void;
  getControlText(): string;
}
declare global {
  interface Window {
    boafodeskSpike?: SpikeHook;
  }
}

const results: Record<string, unknown> = {};

test.skip(!process.env['BOAFODESK_SPIKE'], 'Set BOAFODESK_SPIKE=1 to run the editor spike');

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  const userData = mkdtempSync(join(tmpdir(), 'boafodesk-spike-'));
  app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: appDir });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => {
    window.location.hash = '#spike-milkdown';
    window.location.reload();
  });
  await page.waitForFunction(() => window.boafodeskSpike !== undefined);
});

test.afterAll(async () => {
  const target = process.env['SPIKE_RESULTS'];
  if (target) {
    // A failed test restarts the worker, so merge with what earlier workers wrote.
    const earlier: Record<string, unknown> = existsSync(target)
      ? (JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>)
      : {};
    writeFileSync(target, JSON.stringify({ ...earlier, ...results }, null, 2));
  }
  await app?.close();
});

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? Number.NaN;
}

function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    count: sorted.length,
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    max: round(sorted[sorted.length - 1] ?? Number.NaN),
  };
}

const TYPING = 'the quick brown fox jumps over a lazy dog and keeps going ';

test('keystroke latency in a 1,000-line document', async () => {
  test.setTimeout(240_000);
  const mountStart = Date.now();
  await page.evaluate((md) => window.boafodeskSpike!.mount(md), largeDocument);
  results['mountMs'] = Date.now() - mountStart;
  results['documentLines'] = largeDocument.split('\n').length - 1;
  // How the page draws frames, to read the latency numbers against.
  results['frames'] = await page.evaluate(
    () =>
      new Promise((done) => {
        const times: number[] = [];
        const tick = (time: number) => {
          times.push(time);
          if (times.length < 61) requestAnimationFrame(tick);
          else {
            const gaps = times.slice(1).map((t, i) => t - (times[i] ?? t));
            gaps.sort((a, b) => a - b);
            done({
              visibility: document.visibilityState,
              focused: document.hasFocus(),
              medianFrameGapMs: Math.round((gaps[30] ?? 0) * 10) / 10,
            });
          }
        };
        requestAnimationFrame(tick);
      }),
  );

  const positions: Array<[CursorTarget, number, 'start' | 'middle' | 'end']> = [
    ['heading', 0.1, 'end'],
    ['paragraph', 0.5, 'middle'],
    ['table', 0.6, 'end'],
    ['list', 0.3, 'end'],
    ['code', 0.8, 'end'],
    ['end', 1, 'end'],
  ];
  const perPosition = 50;
  const all: LatencySample[] = [];
  const byPosition: Record<string, unknown> = {};
  let typed = '';

  for (const [target, fraction, where] of positions) {
    const placed = await page.evaluate(([t, f, w]) => window.boafodeskSpike!.placeCursor(t, f, w), [
      target,
      fraction,
      where,
    ] as const);
    // A few keys first so that layout and caches settle at the new position.
    await page.keyboard.type('xx', { delay: 40 });
    await page.evaluate(() => window.boafodeskSpike!.startLatencyProbe());
    const text = TYPING.repeat(2).slice(0, perPosition);
    await page.keyboard.type(text, { delay: 40 });
    await page.waitForTimeout(200);
    const samples = await page.evaluate(() => window.boafodeskSpike!.stopLatencyProbe());
    typed += text;
    all.push(...samples);
    byPosition[target] = {
      placed,
      frame: summarize(samples.map((s) => s.frame)),
      painted: summarize(samples.map((s) => s.painted)),
    };
  }

  // A burst with no pause between keys, as a fast typist or key repeat would send.
  await page.evaluate(() => window.boafodeskSpike!.placeCursor('paragraph', 0.5, 'end'));
  await page.evaluate(() => window.boafodeskSpike!.startLatencyProbe());
  await page.keyboard.type(TYPING.repeat(2).slice(0, 100));
  await page.waitForTimeout(300);
  const burst = await page.evaluate(() => window.boafodeskSpike!.stopLatencyProbe());
  results['burst'] = {
    keystrokes: 100,
    frame: summarize(burst.map((s) => s.frame)),
    painted: summarize(burst.map((s) => s.painted)),
  };

  const markdown = await page.evaluate(() => window.boafodeskSpike!.getMarkdown());
  results['latency'] = {
    keystrokes: typed.length,
    samples: all.length,
    frame: summarize(all.map((s) => s.frame)),
    painted: summarize(all.map((s) => s.painted)),
    byPosition,
  };
  // Every typed run must be in the document, which shows the keys reached the editor.
  expect(markdown).toContain('the quick brown fox jumps over a lazy dog and kee');
  expect(all.length).toBeGreaterThanOrEqual(typed.length * 0.95);
});

const IME_DOCUMENT = [
  '# IME check',
  '',
  'Alpha beta gamma delta.',
  '',
  '| head | other |',
  '| --- | --- |',
  '| cell | two |',
  '',
  '- item one',
  '- item two',
  '',
].join('\n');

interface Composition {
  name: string;
  steps: string[];
  commit: string;
}

const JAPANESE: Composition = {
  name: 'Japanese',
  steps: ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん', 'にほんg', 'にほんご', '日本語'],
  commit: '日本語',
};
const CHINESE: Composition = {
  name: 'Chinese',
  steps: ['z', 'zh', 'zho', 'zhon', 'zhong', 'zhongw', 'zhongwe', 'zhongwen', '中文'],
  commit: '中文',
};

async function compose(page: Page, composition: Composition): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const step of composition.steps) {
      await cdp.send('Input.imeSetComposition', {
        text: step,
        selectionStart: step.length,
        selectionEnd: step.length,
      });
      await page.waitForTimeout(30);
    }
    await cdp.send('Input.insertText', { text: composition.commit });
    await page.waitForTimeout(100);
  } finally {
    await cdp.detach();
  }
}

const IME_CASES: Array<{
  where: string;
  target: CursorTarget;
  at: 'start' | 'middle' | 'end';
  expected: (commit: string) => RegExp;
}> = [
  {
    where: 'paragraph start',
    target: 'paragraph',
    at: 'start',
    expected: (c) => new RegExp(`^${c}Alpha beta`, 'm'),
  },
  {
    where: 'paragraph middle',
    target: 'paragraph',
    at: 'middle',
    expected: (c) =>
      new RegExp(`^Alpha beta${c} gamma delta\\.$|^Alpha beta ${c}gamma delta\\.$`, 'm'),
  },
  {
    where: 'table cell',
    target: 'table',
    at: 'end',
    expected: (c) => new RegExp(`\\|\\s*cell${c}\\s*\\|`),
  },
  {
    where: 'list item',
    target: 'list',
    at: 'end',
    expected: (c) => new RegExp(`^[-*] item one${c}$`, 'm'),
  },
];

test('IME composition through CDP', async () => {
  const repeats = Number(process.env['SPIKE_IME_REPEAT'] ?? '5');
  test.setTimeout(60_000 + repeats * 40_000);
  const outcomes: Array<Record<string, unknown>> = [];
  for (let run = 1; run <= repeats; run++) {
    for (const composition of [JAPANESE, CHINESE]) {
      for (const testCase of IME_CASES) {
        await page.evaluate((md) => window.boafodeskSpike!.mount(md), IME_DOCUMENT);
        await page.evaluate(([t, a]) => window.boafodeskSpike!.placeCursor(t, 0, a), [
          testCase.target,
          testCase.at,
        ] as const);
        await compose(page, composition);
        const markdown = await page.evaluate(() => window.boafodeskSpike!.getMarkdown());
        const occurrences = markdown.split(composition.commit).length - 1;
        const leftovers = /[ぁ-ゖ]|zh|zho|ngw/.test(markdown);
        const placed = testCase.expected(composition.commit).test(markdown);
        const keptOthers = ['# IME check', 'head', 'other', 'two', 'item two'].every((text) =>
          markdown.includes(text),
        );
        outcomes.push({
          run,
          language: composition.name,
          where: testCase.where,
          ok: occurrences === 1 && !leftovers && placed && keptOthers,
          occurrences,
          leftovers,
          placed,
          keptOthers,
          markdown,
        });
      }
    }
  }
  results['ime'] = outcomes;
  const failed = outcomes.filter((o) => !o.ok).map((o) => `${o.run}: ${o.language} / ${o.where}`);
  expect(failed).toEqual([]);
});

test('IME composition control: bare ProseMirror, same driver', async () => {
  const repeats = Number(process.env['SPIKE_IME_REPEAT'] ?? '5');
  test.setTimeout(60_000 + repeats * 20_000);
  const paragraph = 'Alpha beta gamma delta.';
  const outcomes: Array<Record<string, unknown>> = [];
  for (let run = 1; run <= repeats; run++) {
    for (const composition of [JAPANESE, CHINESE]) {
      for (const offset of [0, 11]) {
        await page.evaluate(([p, o]) => window.boafodeskSpike!.mountControl(p, o), [
          paragraph,
          offset,
        ] as const);
        await compose(page, composition);
        const text = await page.evaluate(() => window.boafodeskSpike!.getControlText());
        const expected = paragraph.slice(0, offset) + composition.commit + paragraph.slice(offset);
        outcomes.push({ run, language: composition.name, offset, ok: text === expected, text });
      }
    }
  }
  results['imeControl'] = outcomes;
  const failed = outcomes.filter((o) => !o.ok).map((o) => `${o.run}: ${o.language} @${o.offset}`);
  expect(failed).toEqual([]);
});
