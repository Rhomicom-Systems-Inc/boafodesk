// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BINARY_COPY_MAX, type TabContext, type TabInstance } from '@boafodesk/contracts';
import { createFakeApi, createFakeContext } from '../media/test-helpers';
import { createBinaryTabKind, type BinaryTab } from './binary-tab';
import type { BinaryState } from './binary-state';
import { binaryStrings } from './strings';

const PATH = '/data/blob.bin';

afterEach(() => {
  document.body.replaceChildren();
});

function translate(key: string, values?: Record<string, string | number>): string {
  const name = key.startsWith('viewers:') ? key.slice('viewers:'.length) : null;
  const template = name === null ? undefined : binaryStrings[name];
  if (typeof template !== 'string') return `missing:${key}`;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) =>
    String(values?.[token] ?? ''),
  );
}

interface FakeFile {
  size: number;
  mtimeMs: number;
  looksBinary: boolean;
  /** The byte at an offset. Defaults to the offset modulo 256. */
  byte?: (offset: number) => number;
  missing?: boolean;
}

async function open(file: FakeFile, init: Partial<BinaryState> = {}) {
  const fake = createFakeApi({
    'file:stat': () =>
      file.missing
        ? null
        : {
            size: file.size,
            mtimeMs: file.mtimeMs,
            isFile: true,
            isDirectory: false,
            looksBinary: file.looksBinary,
          },
    'viewer:bytes:read': (request) => {
      const { offset, length } = request as { offset: number; length: number };
      if (file.missing) return { ok: false, reason: 'missing' };
      const end = Math.min(file.size, offset + length);
      const data = new Uint8Array(Math.max(0, end - offset));
      for (let i = 0; i < data.length; i += 1) {
        data[i] = file.byte ? file.byte(offset + i) : (offset + i) % 256;
      }
      return { ok: true, data, size: file.size, mtimeMs: file.mtimeMs };
    },
    'viewer:bytes:search:start': () => ({ ok: true }),
    'viewer:bytes:search:cancel': () => undefined,
  });
  const clipboard: string[] = [];
  const kind = createBinaryTabKind({
    api: () => fake.api,
    writeClipboard: (text) => {
      clipboard.push(text);
      return Promise.resolve();
    },
    newId: () => 'search-0001',
  });
  const tab = createFakeContext({
    activeTab: () => ({ tabId: 'tab-1', kindId: 'binary', title: 'blob.bin', instance: null }),
  });
  const context: TabContext = { ...tab.context, t: translate };
  const host = document.createElement('div');
  document.body.append(host);
  const instance = kind.render(host, kind.create({ path: PATH, ...init }), context) as BinaryTab;
  await vi.waitFor(() => expect(host.querySelector('.kd-binary-row')).not.toBeNull());
  return { fake, tab, host, instance, clipboard, kind };
}

function rowTexts(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll('.kd-binary-row'), (row) => row.textContent ?? '');
}

function viewport(host: HTMLElement): HTMLElement {
  return host.querySelector<HTMLElement>('.kd-binary-viewport')!;
}

function key(target: HTMLElement, name: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
}

function buttonNamed(host: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label);
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

describe('BinaryTab', () => {
  it('shows a binary file in Hex mode with offsets, bytes and characters', async () => {
    const { host, tab, fake } = await open({ size: 100, mtimeMs: 1, looksBinary: true });
    expect(tab.titles).toEqual(['blob.bin']);
    const rows = rowTexts(host);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toContain('00000000');
    expect(rows[0]).toContain('000102030405060708090A0B0C0D0E0F');
    expect(rows[2]).toContain('00000020');
    expect(rows[2]).toContain(' !"#$%&\'()*+,-./');
    expect(rows[6]).toContain('60616263');
    const reads = fake.calls.filter((call) => call.channel === 'viewer:bytes:read');
    expect(reads[0]?.request).toEqual({ path: PATH, offset: 0, length: 64 * 1024 });
    expect(tab.statuses.get('viewers.binary')).toBe('Hex, offset 0x0 of 100 B');
  });

  it('opens a text file in Text mode and remembers the mode', async () => {
    const lines = 'first line\nsecond line\n';
    const { host, instance } = await open({
      size: lines.length,
      mtimeMs: 1,
      looksBinary: false,
      byte: (offset) => lines.charCodeAt(offset),
    });
    expect(rowTexts(host).map((row) => row.slice(8))).toEqual(['first line', 'second line']);
    expect(instance.serialize()).toMatchObject({ mode: 'text', offset: 0, encoding: 'utf-8' });
  });

  it('scrolls Text mode by rows and fills the view at the end of the file', async () => {
    const lines = Array.from(
      { length: 100 },
      (_, i) => `line ${String(i).padStart(2, '0')}\n`,
    ).join('');
    const { host, instance } = await open({
      size: lines.length,
      mtimeMs: 1,
      looksBinary: false,
      byte: (offset) => lines.charCodeAt(offset),
    });
    const view = viewport(host);
    view.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, cancelable: true }));
    await vi.waitFor(() => expect(instance.topOffset()).toBe(3 * 8));
    view.focus();
    key(view, 'ArrowUp');
    key(view, 'ArrowUp');
    await vi.waitFor(() => expect(instance.topOffset()).toBe(2 * 8));
    key(view, 'End', { ctrlKey: true });
    await vi.waitFor(() => expect(instance.topOffset()).toBe(70 * 8));
    await vi.waitFor(() => expect(rowTexts(host).at(-1)).toContain('line 99'));
    expect(rowTexts(host)).toHaveLength(30);
    key(view, 'Home', { ctrlKey: true });
    await vi.waitFor(() => expect(instance.topOffset()).toBe(0));
    expect(instance.selectedRange()).toEqual({ start: 0, end: 1 });
  });

  it('restores its offset, mode and encoding', async () => {
    const { host, instance } = await open(
      { size: 4096, mtimeMs: 1, looksBinary: true },
      { offset: 0x100, mode: 'hex', encoding: 'utf-16le' },
    );
    expect(rowTexts(host)[0]).toContain('00000100');
    expect(instance.serialize()).toEqual({
      path: PATH,
      offset: 0x100,
      mode: 'hex',
      encoding: 'utf-16le',
    });
  });

  it('is read-only: no save, no dirty state and no write channel', async () => {
    const { instance, fake, host } = await open({ size: 64, mtimeMs: 1, looksBinary: true });
    const asTab: TabInstance = instance;
    expect(asTab.save).toBeUndefined();
    expect(asTab.saveAs).toBeUndefined();
    expect(asTab.isDirty).toBeUndefined();
    expect(instance.getPath()).toBe(PATH);
    key(viewport(host), 's', { ctrlKey: true });
    expect(fake.calls.some((call) => call.channel.includes('write'))).toBe(false);
  });

  it('goes to an offset typed in decimal or hex, and to the last byte past the end', async () => {
    const { host, instance } = await open({ size: 100_000, mtimeMs: 1, looksBinary: true });
    const input = host.querySelector<HTMLInputElement>('.kd-binary-offset-input')!;
    input.value = '0x8010';
    key(input, 'Enter');
    await vi.waitFor(() => expect(instance.topOffset()).toBe(0x8010));
    expect(instance.selectedRange()).toEqual({ start: 0x8010, end: 0x8011 });
    input.value = '999999999';
    key(input, 'Enter');
    await vi.waitFor(() =>
      expect(instance.selectedRange()).toEqual({ start: 99_999, end: 100_000 }),
    );
    expect(host.querySelector('.kd-binary-note')?.textContent).toContain('past the end');
    await vi.waitFor(() => expect(instance.topOffset()).toBe(100_000 - 30 * 16));
    await vi.waitFor(() => expect(rowTexts(host).at(-1)).toMatch(/^00018690.*9F/));
    input.value = 'nope';
    key(input, 'Enter');
    expect(host.querySelector('.kd-binary-note')?.textContent).toContain('whole number');
  });

  it('keeps the last row in view when the view gets shorter at the end of the file', async () => {
    const { host, instance } = await open({ size: 100_000, mtimeMs: 1, looksBinary: true });
    const view = viewport(host);
    let height = 100;
    Object.defineProperty(view, 'clientHeight', { configurable: true, get: () => height });
    instance.layout();
    const input = host.querySelector<HTMLInputElement>('.kd-binary-offset-input')!;
    input.value = '999999999';
    key(input, 'Enter');
    await vi.waitFor(() => expect(instance.topOffset()).toBe(100_000 - 5 * 16));
    // A note above the rows takes one row of height away.
    height = 80;
    instance.layout();
    expect(instance.topOffset()).toBe(100_000 - 4 * 16);
    await vi.waitFor(() => expect(rowTexts(host).at(-1)).toMatch(/^00018690/));
    // Away from the end, the top stays where it is.
    key(view, 'Home', { ctrlKey: true });
    await vi.waitFor(() => expect(instance.topOffset()).toBe(0));
    height = 100;
    instance.layout();
    expect(instance.topOffset()).toBe(0);
  });

  it('selects with the keyboard and copies the selection as hex or text', async () => {
    const { host, instance, clipboard } = await open({
      size: 64,
      mtimeMs: 1,
      looksBinary: true,
      byte: (offset) => 0x41 + (offset % 26),
    });
    const view = viewport(host);
    view.focus();
    key(view, 'ArrowRight');
    key(view, 'ArrowRight', { shiftKey: true });
    key(view, 'ArrowRight', { shiftKey: true });
    await vi.waitFor(() => expect(instance.selectedRange()).toEqual({ start: 1, end: 4 }));
    expect(host.querySelectorAll('.kd-binary-hex .kd-binary-selected')).toHaveLength(3);
    key(view, 'c', { ctrlKey: true });
    await vi.waitFor(() => expect(clipboard).toEqual(['42 43 44']));
    buttonNamed(host, 'Copy as text').click();
    await vi.waitFor(() => expect(clipboard).toEqual(['42 43 44', 'BCD']));
    key(view, 'ArrowDown', { shiftKey: true });
    await vi.waitFor(() => expect(instance.selectedRange()).toEqual({ start: 1, end: 20 }));
  });

  it('selects with the mouse', async () => {
    const { host, instance } = await open({ size: 64, mtimeMs: 1, looksBinary: true });
    const cell = (index: number) =>
      host.querySelectorAll<HTMLElement>('.kd-binary-hex [data-o]')[index]!;
    cell(2).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    cell(5).dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, button: 0, shiftKey: true }),
    );
    expect(instance.selectedRange()).toEqual({ start: 2, end: 6 });
  });

  it('refuses to copy more than the copy limit', async () => {
    const { host, instance, clipboard } = await open({
      size: BINARY_COPY_MAX + 10,
      mtimeMs: 1,
      looksBinary: true,
    });
    const view = viewport(host);
    view.focus();
    key(view, 'Home', { ctrlKey: true });
    key(view, 'End', { ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(instance.selectedRange()?.end).toBe(BINARY_COPY_MAX + 10));
    buttonNamed(host, 'Copy as hex').click();
    await vi.waitFor(() =>
      expect(host.querySelector('.kd-binary-note')?.textContent).toContain('Select less'),
    );
    expect(clipboard).toEqual([]);
  });

  it('copies on a DOM copy event and uses clipboard:writeText IPC by default', async () => {
    const fake = createFakeApi({
      'clipboard:writeText': () => undefined,
      'file:stat': () => ({
        size: 16,
        mtimeMs: 1,
        isFile: true,
        isDirectory: false,
        looksBinary: true,
      }),
      'viewer:bytes:read': (request) => {
        const { offset, length } = request as { offset: number; length: number };
        const data = new Uint8Array(Math.min(16, length));
        for (let i = 0; i < data.length; i += 1) data[i] = 0x41 + offset + i;
        return { ok: true, data, size: 16, mtimeMs: 1 };
      },
      'viewer:bytes:search:start': () => ({ ok: true }),
      'viewer:bytes:search:cancel': () => undefined,
    });
    const kind = createBinaryTabKind({ api: () => fake.api, newId: () => 's-1' });
    const tab = createFakeContext();
    const host = document.createElement('div');
    document.body.append(host);
    const instance = kind.render(host, kind.create({ path: PATH }), {
      ...tab.context,
      t: translate,
    }) as BinaryTab;
    await vi.waitFor(() => expect(host.querySelector('.kd-binary-row')).not.toBeNull());
    const view = viewport(host);
    view.focus();
    key(view, 'ArrowRight');
    key(view, 'ArrowRight', { shiftKey: true });
    await vi.waitFor(() => expect(instance.selectedRange()).toEqual({ start: 1, end: 3 }));
    view.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(fake.calls.filter((c) => c.channel === 'clipboard:writeText')).toEqual([
        { channel: 'clipboard:writeText', request: { text: '42 43' } },
      ]),
    );
  });

  it('scrolls by rows with the wheel and saves the top offset', async () => {
    const { host, instance, tab } = await open({ size: 10_000, mtimeMs: 1, looksBinary: true });
    vi.useFakeTimers();
    try {
      viewport(host).dispatchEvent(new WheelEvent('wheel', { deltaY: 60, cancelable: true }));
      await vi.waitFor(() => expect(instance.topOffset()).toBe(48));
      const before = tab.stateChanges.count;
      vi.advanceTimersByTime(500);
      expect(tab.stateChanges.count).toBe(before + 1);
      expect(instance.serialize().offset).toBe(48);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs a search in main, shows progress and selects the match', async () => {
    const { host, instance, fake } = await open({ size: 5000, mtimeMs: 1, looksBinary: true });
    const input = host.querySelector<HTMLInputElement>('.kd-binary-search-input')!;
    input.value = 'DE AD';
    key(input, 'Enter');
    const start = fake.calls.find((call) => call.channel === 'viewer:bytes:search:start');
    expect(start?.request).toMatchObject({
      searchId: 'search-0001',
      tabId: 'tab-1',
      path: PATH,
      from: 0,
      pattern: { kind: 'hex' },
    });
    const cancel = buttonNamed(host, 'Cancel search');
    expect(cancel.hidden).toBe(false);
    fake.emit('viewer:bytes:search:event', {
      searchId: 'search-0001',
      event: { type: 'progress', scanned: 2500, size: 5000 },
    });
    expect(host.querySelector('.kd-binary-note')?.textContent).toBe('Searching, 50% read');
    fake.emit('viewer:bytes:search:event', {
      searchId: 'other-search',
      event: { type: 'found', offset: 1 },
    });
    expect(instance.selectedRange()).toBeNull();
    fake.emit('viewer:bytes:search:event', {
      searchId: 'search-0001',
      event: { type: 'found', offset: 4000 },
    });
    await vi.waitFor(() => expect(instance.topOffset()).toBe(4000));
    expect(instance.selectedRange()).toEqual({ start: 4000, end: 4002 });
    expect(cancel.hidden).toBe(true);
  });

  it('sends text searches with the chosen encoding and checks hex input', async () => {
    const { host, fake } = await open({ size: 5000, mtimeMs: 1, looksBinary: true });
    const input = host.querySelector<HTMLInputElement>('.kd-binary-search-input')!;
    input.value = 'XYZ';
    key(input, 'Enter');
    expect(host.querySelector('.kd-binary-note')?.textContent).toContain('whole hex bytes');
    const select = host.querySelector<HTMLSelectElement>('.kd-binary-encoding')!;
    select.value = 'utf-16be';
    select.dispatchEvent(new Event('change'));
    const kind = host.querySelectorAll<HTMLSelectElement>('select')[1]!;
    kind.value = 'text';
    kind.dispatchEvent(new Event('change'));
    key(input, 'Enter');
    const start = fake.calls.find((call) => call.channel === 'viewer:bytes:search:start');
    expect(start?.request).toMatchObject({
      pattern: { kind: 'text', text: 'XYZ', encoding: 'utf-16be' },
    });
  });

  it('cancels its search from the button, from Escape and when the tab goes away', async () => {
    const { host, instance, fake } = await open({ size: 5000, mtimeMs: 1, looksBinary: true });
    const input = host.querySelector<HTMLInputElement>('.kd-binary-search-input')!;
    input.value = '00';
    key(input, 'Enter');
    key(input, 'Escape');
    const cancels = () =>
      fake.calls.filter((call) => call.channel === 'viewer:bytes:search:cancel').length;
    expect(cancels()).toBe(1);
    fake.emit('viewer:bytes:search:event', {
      searchId: 'search-0001',
      event: { type: 'cancelled' },
    });
    expect(host.querySelector('.kd-binary-note')?.textContent).toBe('Search cancelled.');
    key(input, 'Enter');
    instance.dispose();
    expect(cancels()).toBe(2);
    expect(host.querySelector('.kd-binary')).toBeNull();
  });

  it('shows the Reload bar when the file changes size, and reads what is there after', async () => {
    const file = { size: 200, mtimeMs: 1, looksBinary: true };
    const { host, fake } = await open(file);
    const bar = host.querySelector<HTMLElement>('.kd-binary-bar')!;
    expect(bar.hidden).toBe(true);
    file.size = 40;
    file.mtimeMs = 2;
    fake.emit('file:changed', { path: PATH, change: 'changed', mtimeMs: 2 });
    await vi.waitFor(() => expect(bar.hidden).toBe(false));
    expect(bar.textContent).toContain('changed on disk');
    buttonNamed(host, 'Reload').click();
    await vi.waitFor(() => expect(rowTexts(host)).toHaveLength(3));
    expect(bar.hidden).toBe(true);
    expect(host.querySelector('.kd-binary-note')?.textContent).toBe('');
  });

  it('says when the file is gone', async () => {
    const fake = createFakeApi({ 'file:stat': () => null });
    const kind = createBinaryTabKind({ api: () => fake.api });
    const tab = createFakeContext();
    const host = document.createElement('div');
    document.body.append(host);
    kind.render(host, kind.create({ path: PATH }), { ...tab.context, t: translate });
    await vi.waitFor(() =>
      expect(host.querySelector('.kd-binary-note')?.textContent).toContain('no longer there'),
    );
  });
});
