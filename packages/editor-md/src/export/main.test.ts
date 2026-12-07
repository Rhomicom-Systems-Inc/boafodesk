import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InvokeHandler, MainRegistry } from '@kentedesk/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showSaveDialog = vi.fn();

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  BrowserWindow: { fromId: () => undefined },
  dialog: { showSaveDialog: (...args: unknown[]) => showSaveDialog(...args) },
}));

const { defaultFileName, registerExportMain } = await import('./main');

type Handlers = Record<string, InvokeHandler<never>>;

function setup(isAllowed: (path: string) => boolean) {
  const handlers: Handlers = {};
  const registry = {
    handle: (channel: string, handler: InvokeHandler<never>) => {
      handlers[channel] = handler;
    },
    service: () => ({ isAllowed }),
  } as unknown as MainRegistry;
  registerExportMain(registry);
  return (channel: string, request: unknown) =>
    (handlers[channel] as unknown as (r: unknown, s: { windowId: number }) => Promise<unknown>)(
      request,
      { windowId: 1 },
    );
}

describe('defaultFileName', () => {
  it('adds the extension and removes characters files cannot hold', () => {
    expect(defaultFileName('a/b:c', 'pdf')).toBe('a-b-c.pdf');
    expect(defaultFileName('  ', 'html')).toBe('Untitled.html');
  });
});

describe('export:run', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kd-export-test-'));
    showSaveDialog.mockReset();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes html with local images inlined and offers the document folder', async () => {
    await writeFile(join(dir, 'pic.png'), 'PNG');
    const target = join(dir, 'out.html');
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
    const call = setup((path) => path.startsWith(dir));

    const result = await call('export:run', {
      format: 'html',
      html: '<img src="pic.png"><img src="/etc/passwd.png">',
      documentPath: join(dir, 'doc.md'),
      title: 'doc',
    });

    expect(result).toEqual({ path: target });
    const options = showSaveDialog.mock.calls[0]?.[0] as { defaultPath: string };
    expect(options.defaultPath).toBe(join(dir, 'doc.html'));
    const written = await readFile(target, 'utf8');
    expect(written).toContain(`data:image/png;base64,${Buffer.from('PNG').toString('base64')}`);
    expect(written).toContain('src="/etc/passwd.png"');
  });

  it('returns a null path when the dialog is cancelled', async () => {
    showSaveDialog.mockResolvedValue({ canceled: true });
    const call = setup(() => true);
    expect(
      await call('export:run', { format: 'html', html: 'x', documentPath: null, title: 't' }),
    ).toEqual({ path: null });
  });

  it('refuses a request without its source text', async () => {
    const call = setup(() => true);
    await expect(
      call('export:run', { format: 'docx', html: 'x', documentPath: null, title: 't' }),
    ).rejects.toThrow('needs markdown');
    expect(showSaveDialog).not.toHaveBeenCalled();
  });
});
