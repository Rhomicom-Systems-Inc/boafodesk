import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RemoteEntry } from '@kentedesk/contracts';
import type { EngineRequest } from '../engine/protocol';
import { isSafeCacheName, STALE_CACHE_MS } from './remote-edit';
import { Harness, type FakeEngine } from './test-support';
import { EDIT_FOLDER } from './transfer-main';

let harness: Harness;
afterEach(async () => {
  await harness?.dispose();
});

/** A server with one file. Fetch writes it locally, put reads the local copy back. */
class FakeServer {
  content = 'remote text';
  mtimeMs = 1000;
  readonly uploads: string[] = [];

  entry(): RemoteEntry {
    return {
      name: 'notes.txt',
      type: 'file',
      size: this.content.length,
      mtimeMs: this.mtimeMs,
      mode: 0o644,
    };
  }

  script = (request: EngineRequest, engine: FakeEngine): void => {
    if (request.type !== 'call') return;
    const { call } = request;
    if (call.op === 'fetch') {
      writeFileSync(call.localPath, this.content);
      engine.reply(request.requestId, this.entry());
    } else if (call.op === 'stat') {
      engine.reply(request.requestId, this.entry());
    } else if (call.op === 'put') {
      this.content = readFileSync(call.localPath, 'utf8');
      this.mtimeMs += 1000;
      this.uploads.push(this.content);
      engine.reply(request.requestId, this.entry());
    }
  };
}

/** A harness whose folder watchers fire only when the test says so. */
function setup(): { server: FakeServer; change(): void } {
  const watchers = new Set<(name: string | null) => void>();
  harness = new Harness({
    editDebounceMs: 5,
    watch: (_folder, onChange) => {
      watchers.add(onChange);
      return () => watchers.delete(onChange);
    },
  });
  harness.engine.sshLabels.set('ssh1', 'alice@example.com:22');
  const server = new FakeServer();
  harness.engine.script = server.script;
  return {
    server,
    change: () => {
      for (const watcher of watchers) watcher('notes.txt');
    },
  };
}

/** Writes new text with a later time, so the change is seen even within one clock tick. */
function save(path: string, text: string): void {
  writeFileSync(path, text);
  const later = new Date(statSync(path).mtimeMs + 5000);
  utimesSync(path, later, later);
}

describe('remote editing', () => {
  it('downloads into a private folder, grants it and uploads each save', async () => {
    const { server, change } = setup();
    const { editId, localPath } = await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    expect(localPath).toBe(join(harness.userData, EDIT_FOLDER, editId, 'notes.txt'));
    expect(readFileSync(localPath, 'utf8')).toBe('remote text');
    expect(harness.granted).toEqual([localPath]);

    save(localPath, 'edited');
    change();
    await harness.waitFor('transfer:edit:status', (s) => s.state === 'uploaded');
    expect(harness.eventsOn('transfer:edit:status').map((s) => s.state)).toEqual([
      'uploading',
      'uploaded',
    ]);
    expect(server.uploads).toEqual(['edited']);
  });

  it('does not upload when nothing changed', async () => {
    const { server, change } = setup();
    await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    change();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.uploads).toEqual([]);
  });

  it('reports a conflict and waits for the answer', async () => {
    const { server, change } = setup();
    const { editId, localPath } = await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    server.content = 'changed by someone else';
    server.mtimeMs = 5000;
    save(localPath, 'mine');
    change();
    const conflict = await harness.waitFor('transfer:edit:status', (s) => s.state === 'conflict');
    expect(conflict).toMatchObject({ editId, remotePath: '/srv/notes.txt' });
    expect(server.uploads).toEqual([]);

    await expect(
      harness.invoke('transfer:edit:resolve', { editId, action: 'overwrite' }, 2),
    ).rejects.toThrow(/another window/);
    await harness.invoke('transfer:edit:resolve', { editId, action: 'overwrite' });
    expect(server.uploads).toEqual(['mine']);
    expect(harness.eventsOn('transfer:edit:status').at(-1)?.state).toBe('uploaded');
  });

  it('keeps the remote file on skip and uploads the next save', async () => {
    const { server, change } = setup();
    const { editId, localPath } = await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    server.mtimeMs = 5000;
    save(localPath, 'mine');
    change();
    await harness.waitFor('transfer:edit:status', (s) => s.state === 'conflict');
    await harness.invoke('transfer:edit:resolve', { editId, action: 'skip' });
    expect(server.uploads).toEqual([]);

    save(localPath, 'mine again');
    change();
    await harness.waitFor('transfer:edit:status', (s) => s.state === 'uploaded');
    expect(server.uploads).toEqual(['mine again']);
  });

  it('reports upload errors', async () => {
    const { change } = setup();
    const { localPath } = await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    harness.engine.script = (request, engine) => {
      if (request.type === 'call') engine.fail(request.requestId, 'Disk full');
    };
    save(localPath, 'edited');
    change();
    const error = await harness.waitFor('transfer:edit:status', (s) => s.state === 'error');
    expect(error.message).toBe('Disk full');
  });

  it('refuses names that are unsafe as local file names', async () => {
    setup();
    await expect(
      harness.invoke('transfer:edit:open', { connectionId: 'ssh1', remotePath: '/srv/..' }),
    ).rejects.toThrow(/cannot be used as a file name/);
    expect(isSafeCacheName('a\\b', 'linux')).toBe(false);
    expect(isSafeCacheName('a:b', 'win32')).toBe(false);
    expect(isSafeCacheName('CON.txt', 'win32')).toBe(false);
    expect(isSafeCacheName('trailing.', 'win32')).toBe(false);
    expect(isSafeCacheName('a:b', 'darwin')).toBe(true);
  });

  it('refuses unknown connections', async () => {
    setup();
    await expect(
      harness.invoke('transfer:edit:open', { connectionId: 'gone', remotePath: '/srv/notes.txt' }),
    ).rejects.toThrow('Unknown connection');
  });

  it('deletes the local copy when the connection closes', async () => {
    setup();
    const { localPath } = await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    harness.engine.sshClosed('ssh1');
    await expect.poll(() => existsSync(localPath)).toBe(false);
  });

  it('deletes local copies after a crash', async () => {
    setup();
    const { localPath } = await harness.invoke('transfer:edit:open', {
      connectionId: 'ssh1',
      remotePath: '/srv/notes.txt',
    });
    harness.engine.crash();
    await expect.poll(() => existsSync(localPath)).toBe(false);
  });

  it('sweeps cache folders older than a week at startup and keeps newer ones', async () => {
    setup();
    const root = join(harness.userData, EDIT_FOLDER);
    await harness.main.swept;
    mkdirSync(join(root, 'old'), { recursive: true });
    mkdirSync(join(root, 'new'), { recursive: true });
    const old = new Date(Date.now() - STALE_CACHE_MS - 60_000);
    utimesSync(join(root, 'old'), old, old);
    expect(await harness.main.edits.sweep(Date.now())).toBe(1);
    expect(existsSync(join(root, 'old'))).toBe(false);
    expect(existsSync(join(root, 'new'))).toBe(true);
  });
});
