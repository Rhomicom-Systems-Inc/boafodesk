import { describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ActiveTab,
  type QuickPickOptions,
} from '@boafodesk/contracts';
import {
  formatDocumentCommand,
  goToLineCommand,
  openPreviewCommand,
  openTreeCommand,
  parseLocation,
  toggleWordWrapCommand,
} from './commands';

const tab = (kindId: string, reveal = vi.fn(), path: string | null = null): ActiveTab => ({
  tabId: 't',
  kindId,
  title: 't',
  instance: { serialize: () => ({}), dispose: () => undefined, reveal, getPath: () => path },
});

describe('parseLocation', () => {
  it('reads line and optional column', () => {
    expect(parseLocation('12')).toEqual({ line: 12 });
    expect(parseLocation(' 12 : 4 ')).toEqual({ line: 12, column: 4 });
    expect(parseLocation('0')).toBeNull();
    expect(parseLocation('abc')).toBeNull();
    expect(parseLocation('')).toBeNull();
  });
});

describe('commands', () => {
  it('are enabled only for code tabs', () => {
    const code = unavailableWorkbenchServices({ activeTab: () => tab('code') });
    const other = unavailableWorkbenchServices({ activeTab: () => tab('markdown') });
    expect(goToLineCommand.enabled?.(code)).toBe(true);
    expect(goToLineCommand.enabled?.(other)).toBe(false);
    expect(toggleWordWrapCommand.enabled?.(other)).toBe(false);
    expect(goToLineCommand.keybinding).toBe('Ctrl+G');
  });

  it('goToLine reveals the picked location', async () => {
    const reveal = vi.fn();
    let options: QuickPickOptions<{ line: number }> | null = null;
    const services = unavailableWorkbenchServices({
      activeTab: () => tab('code', reveal),
      showQuickPick: (<T>(opts: QuickPickOptions<T>) => {
        options = opts as unknown as QuickPickOptions<{ line: number }>;
        return Promise.resolve((opts.items('42') as unknown as { value: T }[])[0]!.value);
      }) as never,
    });
    await goToLineCommand.run(services);
    expect(reveal).toHaveBeenCalledWith({ line: 42 });
    expect(options!.items('nope')).toEqual([]);
  });

  it('toggleWordWrap flips the setting and starts from the default when it is missing', async () => {
    const set = vi.fn(() => Promise.resolve());
    await toggleWordWrapCommand.run(
      unavailableWorkbenchServices({
        settings: { get: <T>(): T => true as T, set, onChange: () => () => undefined },
      }),
    );
    expect(set).toHaveBeenCalledWith('code.wordWrap', false);
    await toggleWordWrapCommand.run(
      unavailableWorkbenchServices({
        settings: {
          get: () => {
            throw new Error('x');
          },
          set,
          onChange: () => () => undefined,
        },
      }),
    );
    expect(set).toHaveBeenLastCalledWith('code.wordWrap', true);
  });
});

describe('openPreview command', () => {
  it('is enabled for a saved HTML or SVG file in a code tab only', () => {
    const enabled = (active: ActiveTab) =>
      openPreviewCommand.enabled?.(unavailableWorkbenchServices({ activeTab: () => active }));
    expect(enabled(tab('code', vi.fn(), '/a/index.html'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/page.HTM'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/logo.svg'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/main.ts'))).toBe(false);
    expect(enabled(tab('code', vi.fn(), null))).toBe(false);
    expect(enabled(tab('markdown', vi.fn(), '/a/index.html'))).toBe(false);
  });

  it('opens HTML in the preview and SVG in the image viewer, to the right', async () => {
    const openFile = vi.fn(() => Promise.resolve());
    const run = (path: string) =>
      openPreviewCommand.run(
        unavailableWorkbenchServices({
          activeTab: () => tab('code', vi.fn(), path),
          openFile: openFile as never,
        }),
      );
    await run('/a/index.html');
    expect(openFile).toHaveBeenLastCalledWith('/a/index.html', {
      kindId: 'html-preview',
      split: 'right',
    });
    await run('/a/logo.svg');
    expect(openFile).toHaveBeenLastCalledWith('/a/logo.svg', { kindId: 'image', split: 'right' });
  });

  it('shows a failure in the status bar', async () => {
    const showStatus = vi.fn();
    await openPreviewCommand.run(
      unavailableWorkbenchServices({
        activeTab: () => tab('code', vi.fn(), '/a/index.html'),
        openFile: () => Promise.reject(new Error('nope')),
        showStatus,
        translate: (key, values) => `${key} ${JSON.stringify(values)}`,
      }),
    );
    expect(showStatus).toHaveBeenCalledWith('editor-code:previewFailed {"message":"nope"}');
  });
});

describe('openTree command', () => {
  it('is enabled for a saved XML or JSON file in a code tab only', () => {
    const enabled = (active: ActiveTab) =>
      openTreeCommand.enabled?.(unavailableWorkbenchServices({ activeTab: () => active }));
    expect(enabled(tab('code', vi.fn(), '/a/data.json'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/config.JSONC'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/feed.xml'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/logo.svg'))).toBe(true);
    expect(enabled(tab('code', vi.fn(), '/a/main.ts'))).toBe(false);
    expect(enabled(tab('code', vi.fn(), null))).toBe(false);
    expect(enabled(tab('markdown', vi.fn(), '/a/data.json'))).toBe(false);
  });

  it('opens the tree to the right', async () => {
    const openFile = vi.fn(() => Promise.resolve());
    await openTreeCommand.run(
      unavailableWorkbenchServices({
        activeTab: () => tab('code', vi.fn(), '/a/data.json'),
        openFile: openFile as never,
      }),
    );
    expect(openFile).toHaveBeenCalledWith('/a/data.json', { kindId: 'tree', split: 'right' });
  });

  it('says so, and opens nothing, for a file over the tree size limit', async () => {
    const openFile = vi.fn(() => Promise.resolve());
    const showStatus = vi.fn();
    const big: ActiveTab = {
      tabId: 't',
      kindId: 'code',
      title: 't',
      instance: {
        serialize: () => ({}),
        dispose: () => undefined,
        getPath: () => '/a/big.json',
        getText: () => 'x'.repeat(50 * 1024 * 1024 + 1),
      },
    };
    await openTreeCommand.run(
      unavailableWorkbenchServices({
        activeTab: () => big,
        openFile: openFile as never,
        showStatus,
        translate: (key: string, values?: Record<string, unknown>) =>
          `${key}:${String(values?.limit)}`,
      }),
    );
    expect(openFile).not.toHaveBeenCalled();
    expect(showStatus).toHaveBeenCalledWith('editor-code:treeTooLarge:50');
  });

  it('reports a failure in the status bar', async () => {
    const showStatus = vi.fn();
    await openTreeCommand.run(
      unavailableWorkbenchServices({
        activeTab: () => tab('code', vi.fn(), '/a/data.json'),
        openFile: (() => Promise.reject(new Error('boom'))) as never,
        showStatus,
        translate: (key: string, values?: Record<string, unknown>) =>
          `${key}:${String(values?.message)}`,
      }),
    );
    expect(showStatus).toHaveBeenCalledWith('editor-code:treeFailed:boom');
  });
});

describe('formatDocument command', () => {
  const jsonTab = (path: string | null, formatDocument?: () => void): ActiveTab => ({
    tabId: 't',
    kindId: 'code',
    title: 't',
    instance: {
      serialize: () => ({}),
      dispose: () => undefined,
      getPath: () => path,
      ...(formatDocument ? { formatDocument } : {}),
    } as never,
  });

  it('is enabled for a saved JSON file in a code tab only', () => {
    const enabled = (active: ActiveTab) =>
      formatDocumentCommand.enabled?.(unavailableWorkbenchServices({ activeTab: () => active }));
    expect(enabled(jsonTab('/a/data.json', vi.fn()))).toBe(true);
    expect(enabled(jsonTab('/a/data.jsonc', vi.fn()))).toBe(true);
    expect(enabled(jsonTab('/a/feed.xml', vi.fn()))).toBe(false);
    expect(enabled(jsonTab(null, vi.fn()))).toBe(false);
    expect(enabled(tab('markdown', vi.fn(), '/a/data.json'))).toBe(false);
  });

  it('formats the active tab', async () => {
    const format = vi.fn();
    await formatDocumentCommand.run(
      unavailableWorkbenchServices({ activeTab: () => jsonTab('/a/data.json', format) }),
    );
    expect(format).toHaveBeenCalledOnce();
  });
});
