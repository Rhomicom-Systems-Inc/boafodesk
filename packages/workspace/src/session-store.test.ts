import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WindowSession } from '@boafodesk/contracts';
import { emptyWindow, SessionStore } from './session-store';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-session-'));
  file = join(dir, 'session.json');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const create = () => new SessionStore({ file, delayMs: 60_000, onError: () => undefined });

const session = (bufferId: string): WindowSession => ({
  layout: null,
  tabs: [{ id: `t-${bufferId}`, kind: 'text', title: 'Text', state: { bufferId } }],
  activeTabId: null,
  sidebarView: null,
  dirtyTabs: 1,
});

describe('SessionStore', () => {
  it('reports a missing or broken file', async () => {
    expect(await create().load()).toBe('missing');
    writeFileSync(file, 'nope');
    expect(await create().load()).toBe('invalid');
  });

  it('saves open windows and restores them in order', async () => {
    const first = create();
    first.attach(1);
    first.attach(2);
    first.updateSession(1, session('a'));
    first.update(2, { bounds: { x: 1, y: 2, width: 300, height: 200 }, maximized: true });
    first.updateSession(99, session('ignored'));
    await first.flush();

    const second = create();
    expect(await second.load()).toBe('loaded');
    expect([...second.referencedBufferIds()]).toEqual(['a']);
    const windows = second.takePending();
    expect(windows).toHaveLength(2);
    expect(windows[0]?.session).toEqual(session('a'));
    expect(windows[1]).toEqual({
      ...emptyWindow(),
      bounds: { x: 1, y: 2, width: 300, height: 200 },
      maximized: true,
    });
    expect(second.takePending()).toEqual([]);
  });

  it('forgets removed windows and keeps the last closed one', async () => {
    const store = create();
    store.attach(1);
    store.attach(2);
    store.updateSession(1, session('a'));
    store.updateSession(2, session('b'));
    store.remove(1);
    store.keep(2);
    expect(store.get(2)).toBeUndefined();
    await store.flush();
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { windows: unknown[] };
    expect(saved.windows).toHaveLength(1);
    expect([...store.referencedBufferIds()]).toEqual(['b']);
  });

  it('moves a broken file to session.json.bak before writing a new one', async () => {
    writeFileSync(file, 'old broken');
    writeFileSync(`${file}.bak`, 'older broken');
    const store = create();
    expect(await store.load()).toBe('invalid');
    expect(store.loadedMtimeMs).toBeNull();
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('old broken');
    expect(existsSync(file)).toBe(false);
    store.attach(1);
    await store.flush();
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('old broken');
    expect(await create().load()).toBe('loaded');
  });

  it('records the mtime of a loaded file', async () => {
    const first = create();
    first.attach(1);
    await first.flush();
    const second = create();
    await second.load();
    expect(second.loadedMtimeMs).toBeGreaterThan(0);
  });

  it('saves tabs on their way to a window with that window, or as a new window', async () => {
    const store = create();
    store.attach(1);
    store.attach(2);
    store.updateSession(1, session('a'));
    const moved = session('m').tabs;
    store.addTabs(1, moved);
    store.addTabs(2, session('n').tabs);
    store.addPendingWindow(session('o').tabs);
    expect(store.get(1)?.session?.tabs.map((t) => t.id)).toEqual(['t-a', 't-m']);
    expect(store.get(2)?.session?.tabs.map((t) => t.id)).toEqual(['t-n']);
    await store.flush();
    const next = create();
    expect(await next.load()).toBe('loaded');
    expect([...next.referencedBufferIds()].sort()).toEqual(['a', 'm', 'n', 'o']);
    expect(next.takePending()).toHaveLength(3);
  });
});
