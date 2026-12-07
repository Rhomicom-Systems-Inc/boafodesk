import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InvokeHandler, MainRegistry } from '@kentedesk/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showSaveDialog = vi.fn();
const run = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  BrowserWindow: { fromId: () => undefined },
  dialog: { showSaveDialog: (...args: unknown[]) => showSaveDialog(...args) },
}));

vi.mock('./pandoc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findPandoc: () => '/bin/pandoc',
  runProcess: run,
}));

/** A fresh module each time, because the pandoc probe caches its answer. */
async function setup(isAllowed: (path: string) => boolean) {
  const handlers: Record<string, unknown> = {};
  const registry = {
    handle: (channel: string, handler: InvokeHandler<never>) => {
      handlers[channel] = handler;
    },
    service: () => ({ isAllowed }),
  } as unknown as MainRegistry;
  const { registerExportMain } = await import('./main');
  registerExportMain(registry);
  return (request: unknown) =>
    (handlers['export:run'] as (r: unknown, s: { windowId: number }) => Promise<unknown>)(request, {
      windowId: 1,
    });
}

describe('pandoc export', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kd-export-pandoc-'));
    showSaveDialog.mockReset();
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(dir, 'out.docx') });
    run.mockReset();
    vi.resetModules();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('refuses a pandoc older than 2.15 and does not convert', async () => {
    run.mockResolvedValue({ code: 0, stdout: 'pandoc 2.9.2\n', stderr: '' });
    const call = await setup(() => true);
    await expect(
      call({ format: 'docx', markdown: 'x', documentPath: null, title: 't' }),
    ).rejects.toThrow(/update pandoc/i);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs a sandboxed pandoc on rewritten Markdown', async () => {
    await writeFile(join(dir, 'pic.png'), 'PNG');
    run.mockImplementation(async (_binary: string, args: string[], _input: string | null) => {
      const output = args[args.indexOf('-o') + 1] as string;
      if (output) await writeFile(output, 'DOCX');
      return { code: 0, stdout: 'pandoc 3.1\n', stderr: '' };
    });
    const call = await setup((path) => path.startsWith(dir));
    const markdown = [
      '---',
      'epub-cover-image: /etc/passwd',
      '---',
      '![ok](pic.png) ![remote](https://x.test/a.png) ![no](/etc/passwd.png)',
    ].join('\n');

    await call({ format: 'docx', markdown, documentPath: join(dir, 'doc.md'), title: 't' });

    const conversion = run.mock.calls.find((c) => (c[1] as string[]).includes('--sandbox'));
    expect(conversion).toBeDefined();
    const input = conversion?.[2] as string;
    expect(input).not.toContain('epub-cover-image');
    expect(input).toContain(
      `![ok](data:image/png;base64,${Buffer.from('PNG').toString('base64')})`,
    );
    expect(input).toContain('remote');
    expect(input).not.toContain('x.test');
    expect(input).not.toContain('/etc/passwd');
  });
});
