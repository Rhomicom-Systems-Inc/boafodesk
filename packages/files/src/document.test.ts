import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newDocumentState,
  type DocumentState,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type BoafodeskApi,
} from '@boafodesk/contracts';
import {
  BUFFER_MAX_CHARS,
  BUFFER_SYNC_DELAY_MS,
  TextDocument,
  type DocumentCallbacks,
} from './document';

type Handler = (request: unknown) => unknown;

/** A BoafodeskApi that records calls and answers from handlers the test sets. */
class FakeApi implements BoafodeskApi {
  readonly windowId = 1;
  readonly platform = 'darwin';
  readonly calls: Array<{ channel: InvokeChannel; request: unknown }> = [];
  readonly handlers = new Map<InvokeChannel, Handler>();
  private readonly listeners = new Map<EventChannel, Set<(payload: unknown) => void>>();

  answer<C extends InvokeChannel>(
    channel: C,
    handler: (request: InvokeRequest<C>) => InvokeResponse<C> | Promise<InvokeResponse<C>>,
  ): void {
    this.handlers.set(channel, handler as Handler);
  }

  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: InvokeRequest<C> extends void ? [] : [request: InvokeRequest<C>]
  ): Promise<InvokeResponse<C>> {
    const request = args[0];
    this.calls.push({ channel, request });
    const handler = this.handlers.get(channel);
    return Promise.resolve(handler ? handler(request) : undefined) as Promise<InvokeResponse<C>>;
  }

  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void {
    const set = this.listeners.get(channel) ?? new Set();
    set.add(listener as (payload: unknown) => void);
    this.listeners.set(channel, set);
    return () => set.delete(listener as (payload: unknown) => void);
  }

  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const listener of this.listeners.get(channel) ?? []) listener(payload);
  }

  listenerCount(channel: EventChannel): number {
    return this.listeners.get(channel)?.size ?? 0;
  }

  grantDroppedFiles(): Promise<string[]> {
    return Promise.resolve([]);
  }

  channels(): InvokeChannel[] {
    return this.calls.map((call) => call.channel);
  }

  requests<C extends InvokeChannel>(channel: C): InvokeRequest<C>[] {
    return this.calls
      .filter((c) => c.channel === channel)
      .map((c) => c.request as InvokeRequest<C>);
  }
}

function callbacks() {
  return {
    onDirtyChange: vi.fn<DocumentCallbacks['onDirtyChange']>(),
    onExternalChange: vi.fn<DocumentCallbacks['onExternalChange']>(),
    onStateChange: vi.fn<DocumentCallbacks['onStateChange']>(),
  };
}

const PATH = '/work/notes.md';

function fileRead(text = 'from disk\n', mtimeMs = 100) {
  return { text, encoding: 'utf-8', bom: false, eol: 'crlf' as const, mtimeMs, size: text.length };
}

let api: FakeApi;

beforeEach(() => {
  api = new FakeApi();
  api.answer('buffer:get', () => null);
  api.answer('file:read', () => fileRead());
});

afterEach(() => {
  vi.useRealTimers();
});

function open(state: DocumentState = newDocumentState('buf-1', PATH)) {
  const cb = callbacks();
  return { doc: new TextDocument(state, cb, api), cb };
}

describe('TextDocument load', () => {
  it('reads the file when main holds no buffer, and starts watching', async () => {
    const { doc, cb } = open();
    expect(await doc.load()).toEqual({ text: 'from disk\n', dirty: false });
    expect(doc.state).toMatchObject({ eol: 'crlf', diskMtimeMs: 100 });
    expect(cb.onStateChange).toHaveBeenCalled();
    expect(api.requests('file:watch')).toEqual([{ path: PATH }]);
  });

  it('prefers the unsaved buffer over the file', async () => {
    api.answer('buffer:get', () => ({ text: 'unsaved', dirty: true }));
    const { doc, cb } = open();
    expect(await doc.load()).toEqual({ text: 'unsaved', dirty: true });
    expect(api.channels()).not.toContain('file:read');
    expect(cb.onDirtyChange).toHaveBeenCalledWith(true);
  });

  it('loads an untitled document as empty without watching', async () => {
    const { doc } = open(newDocumentState('buf-2'));
    expect(await doc.load()).toEqual({ text: '', dirty: false });
    expect(api.channels()).toEqual(['buffer:get']);
  });

  it('stops a watch that finished after dispose', async () => {
    let finishWatch: () => void = () => undefined;
    api.answer('file:watch', () => new Promise<void>((resolve) => (finishWatch = resolve)));
    const { doc } = open();
    const loading = doc.load();
    await vi.waitFor(() => expect(api.channels()).toContain('file:watch'));
    doc.dispose();
    finishWatch();
    await loading;
    expect(api.requests('file:unwatch')).toEqual([{ path: PATH }]);
  });
});

describe('TextDocument buffer sync', () => {
  it('sends text to main once typing pauses, pulling it only then', async () => {
    vi.useFakeTimers();
    const { doc, cb } = open();
    await doc.load();
    const getText = vi.fn(() => 'typed');
    doc.changed(getText);
    doc.changed(getText);
    doc.changed(getText);
    expect(cb.onDirtyChange).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(BUFFER_SYNC_DELAY_MS - 1);
    expect(api.channels()).not.toContain('buffer:set');
    vi.advanceTimersByTime(1);
    expect(getText).toHaveBeenCalledTimes(1);
    expect(api.requests('buffer:set')).toEqual([{ bufferId: 'buf-1', text: 'typed', dirty: true }]);
  });

  it('drops the old backup when the text is over the buffer limit', async () => {
    vi.useFakeTimers();
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'a'.repeat(BUFFER_MAX_CHARS + 1));
    vi.advanceTimersByTime(BUFFER_SYNC_DELAY_MS);
    expect(api.channels()).not.toContain('buffer:set');
    expect(api.requests('buffer:delete')).toEqual([{ bufferId: 'buf-1' }]);
    expect(doc.isDirty()).toBe(true);
  });

  it('flushes pending text on dispose without deleting the buffer', async () => {
    vi.useFakeTimers();
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'typed');
    doc.dispose();
    expect(api.requests('buffer:set')).toHaveLength(1);
    expect(api.channels()).not.toContain('buffer:delete');
    expect(api.requests('file:unwatch')).toEqual([{ path: PATH }]);
    expect(api.listenerCount('file:changed')).toBe(0);
  });

  it('deletes the buffer on close and sends nothing pending', async () => {
    vi.useFakeTimers();
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'typed');
    await doc.close();
    expect(api.channels()).toContain('buffer:delete');
    expect(api.channels()).not.toContain('buffer:set');
  });
});

describe('TextDocument save', () => {
  it('writes with the read encoding and mtime, then marks clean', async () => {
    api.answer('file:write', () => ({ ok: true, mtimeMs: 200, size: 5 }));
    const { doc, cb } = open();
    await doc.load();
    doc.changed(() => 'new');
    expect(await doc.save('new')).toEqual({ ok: true });
    expect(api.requests('file:write')[0]).toMatchObject({
      path: PATH,
      text: 'new',
      eol: 'crlf',
      expectedMtimeMs: 100,
    });
    expect(doc.isDirty()).toBe(false);
    expect(doc.state.diskMtimeMs).toBe(200);
    expect(api.channels()).toContain('buffer:delete');
    expect(cb.onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('reports a conflict and stays dirty when the file changed on disk', async () => {
    api.answer('file:write', () => ({ ok: false, reason: 'changed-on-disk' }));
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'new');
    expect(await doc.save('new')).toEqual({ ok: false, reason: 'changed-on-disk' });
    expect(doc.isDirty()).toBe(true);
    expect(doc.state.diskMtimeMs).toBe(100);
  });

  it('reports text the encoding cannot hold as a failed save and stays dirty', async () => {
    api.answer('file:write', () => ({ ok: false, reason: 'unencodable' }));
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'Ω');
    const result = await doc.save('Ω');
    expect(result).toMatchObject({ ok: false, reason: 'failed' });
    expect(result.ok === false && result.message).toMatch(/UTF-8/);
    expect(doc.isDirty()).toBe(true);
  });

  it('overwrites without the mtime check when asked', async () => {
    api.answer('file:write', () => ({ ok: true, mtimeMs: 300, size: 3 }));
    const { doc } = open();
    await doc.load();
    await doc.save('new', { overwrite: true });
    expect(api.requests('file:write')[0]?.expectedMtimeMs).toBeNull();
  });

  it('keeps edits made while the save ran dirty and backed up', async () => {
    vi.useFakeTimers();
    let finishWrite: () => void = () => undefined;
    api.answer(
      'file:write',
      () =>
        new Promise((resolve) => {
          finishWrite = () => resolve({ ok: true, mtimeMs: 200, size: 3 });
        }),
    );
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'one');
    const saving = doc.save('one');
    await vi.waitFor(() => expect(api.channels()).toContain('file:write'));
    doc.changed(() => 'one two');
    finishWrite();
    expect(await saving).toEqual({ ok: true });
    expect(doc.isDirty()).toBe(true);
    expect(api.channels()).not.toContain('buffer:delete');
    vi.advanceTimersByTime(BUFFER_SYNC_DELAY_MS);
    expect(api.requests('buffer:set').at(-1)?.text).toBe('one two');
  });

  it('reports a failed write with its message', async () => {
    api.answer('file:write', () => Promise.reject(new Error('disk full')));
    const { doc } = open();
    await doc.load();
    expect(await doc.save('x')).toEqual({ ok: false, reason: 'failed', message: 'disk full' });
  });

  it('asks for a path when the document is untitled, and handles cancel', async () => {
    api.answer('dialog:saveAs', () => ({ path: null }));
    const { doc } = open(newDocumentState('buf-3'));
    await doc.load();
    doc.changed(() => 'draft');
    expect(await doc.save('draft')).toEqual({ ok: false, reason: 'cancelled' });
    expect(api.requests('dialog:saveAs')).toEqual([{ filter: 'any' }]);
    expect(api.channels()).not.toContain('file:write');
    expect(doc.isDirty()).toBe(true);
  });

  it('saves as UTF-8 when Save As meets text the old encoding cannot hold', async () => {
    api.answer('file:read', () => ({ ...fileRead(), encoding: 'iso-8859-1', bom: false }));
    api.answer('dialog:saveAs', () => ({ path: '/work/copy.txt' }));
    api.answer('file:write', (request) =>
      request.encoding === 'utf-8'
        ? { ok: true, mtimeMs: 500, size: 3 }
        : { ok: false, reason: 'unencodable' },
    );
    const { doc } = open();
    await doc.load();
    doc.changed(() => '€');
    expect(await doc.saveAs('€')).toEqual({ ok: true });
    expect(api.requests('file:write').map((r) => r.encoding)).toEqual(['iso-8859-1', 'utf-8']);
    expect(doc.state.encoding).toBe('utf-8');
    expect(doc.isDirty()).toBe(false);
  });

  it('moves the watch to the new path after Save As', async () => {
    api.answer('dialog:saveAs', () => ({ path: '/work/copy.md' }));
    api.answer('file:write', () => ({ ok: true, mtimeMs: 500, size: 1 }));
    const { doc, cb } = open();
    await doc.load();
    expect(await doc.saveAs('x', 'markdown')).toEqual({ ok: true });
    expect(api.requests('dialog:saveAs')).toEqual([{ defaultPath: PATH, filter: 'markdown' }]);
    expect(api.requests('file:write')[0]?.expectedMtimeMs).toBeNull();
    expect(doc.path).toBe('/work/copy.md');
    expect(api.requests('file:unwatch')).toEqual([{ path: PATH }]);
    expect(api.requests('file:watch').at(-1)).toEqual({ path: '/work/copy.md' });
    expect(cb.onStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: '/work/copy.md' }),
    );
  });
});

describe('TextDocument outside changes', () => {
  it('ignores the watch event caused by its own save', async () => {
    api.answer('file:write', () => ({ ok: true, mtimeMs: 200, size: 3 }));
    const { doc, cb } = open();
    await doc.load();
    await doc.save('new');
    api.emit('file:changed', { path: PATH, change: 'changed', mtimeMs: 200 });
    expect(cb.onExternalChange).not.toHaveBeenCalled();
  });

  it('reports changes from outside, deletes, and ignores other files', async () => {
    const { doc, cb } = open();
    await doc.load();
    api.emit('file:changed', { path: '/work/other.md', change: 'changed', mtimeMs: 900 });
    api.emit('file:changed', { path: PATH, change: 'changed', mtimeMs: 900 });
    api.emit('file:changed', { path: PATH, change: 'deleted', mtimeMs: null });
    expect(cb.onExternalChange.mock.calls.map(([change]) => change.change)).toEqual([
      'changed',
      'deleted',
    ]);
  });

  it('reloads from disk, dropping unsaved text', async () => {
    const { doc } = open();
    await doc.load();
    doc.changed(() => 'mine');
    api.answer('file:read', () => fileRead('theirs\n', 900));
    expect(await doc.reload()).toBe('theirs\n');
    expect(doc.isDirty()).toBe(false);
    expect(doc.state.diskMtimeMs).toBe(900);
    expect(api.channels()).toContain('buffer:delete');
  });

  it('refuses to reload an untitled document', async () => {
    const { doc } = open(newDocumentState('buf-4'));
    await expect(doc.reload()).rejects.toThrow();
  });

  it('keeps the editor text and the new mtime with keepMine', async () => {
    api.answer('file:write', () => ({ ok: true, mtimeMs: 950, size: 1 }));
    const { doc } = open();
    await doc.load();
    doc.keepMine(900);
    await doc.save('x');
    expect(api.requests('file:write')[0]?.expectedMtimeMs).toBe(900);
  });
});
