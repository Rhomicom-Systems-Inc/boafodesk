import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TransferJob } from '@boafodesk/contracts';
import type { EngineRequest } from '../engine/protocol';
import { Harness, tick, type FakeEngine } from './test-support';

let harness: Harness;
afterEach(async () => {
  await harness?.dispose();
});

const job = (extra: Partial<TransferJob> = {}): TransferJob => ({
  jobId: 'job1',
  batchId: 'batch1',
  connectionId: 'ssh1',
  server: 'alice@example.com:22 (SFTP)',
  direction: 'upload',
  localPath: '/home/alice/a.txt',
  remotePath: '/srv/a.txt',
  bytesTotal: 10,
  bytesDone: 0,
  rate: 0,
  state: 'queued',
  attempts: 0,
  ...extra,
});

/** Answers every call with what `answer` returns, or fails it when that throws. */
function callScript(answer: (request: Extract<EngineRequest, { type: 'call' }>) => unknown) {
  return (request: EngineRequest, engine: FakeEngine): void => {
    if (request.type !== 'call') return;
    try {
      engine.reply(request.requestId, answer(request));
    } catch (error) {
      engine.fail(request.requestId, (error as Error).message);
    }
  };
}

describe('transfer:fs:*', () => {
  it('passes calls on SSH connections to the engine and returns the values', async () => {
    harness = new Harness();
    harness.engine.sshLabels.set('ssh1', 'alice@example.com:22');
    harness.engine.script = callScript((request) => {
      if (request.call.op === 'realpath') return '/home/alice';
      if (request.call.op === 'list') {
        return {
          path: request.call.path,
          entries: [{ name: 'a.txt', type: 'file', size: 3, mtimeMs: 1, mode: 0o644 }],
        };
      }
      return null;
    });
    expect(
      await harness.invoke('transfer:fs:realpath', { connectionId: 'ssh1', path: '.' }),
    ).toEqual({ path: '/home/alice' });
    const listed = await harness.invoke('transfer:fs:list', { connectionId: 'ssh1', path: '/srv' });
    expect(listed.entries.map((entry) => entry.name)).toEqual(['a.txt']);
    await harness.invoke('transfer:fs:mkdir', { connectionId: 'ssh1', path: '/srv/new' });
    await harness.invoke('transfer:fs:rename', { connectionId: 'ssh1', from: '/a', to: '/b' });
    await harness.invoke('transfer:fs:delete', { connectionId: 'ssh1', paths: ['/a', '/b'] });
    expect(harness.engine.ofType('call').map((request) => request.call)).toEqual([
      { op: 'realpath', path: '.' },
      { op: 'list', path: '/srv' },
      { op: 'mkdir', path: '/srv/new' },
      { op: 'rename', from: '/a', to: '/b' },
      { op: 'delete', paths: ['/a', '/b'] },
    ]);
  });

  it('turns engine errors into readable errors', async () => {
    harness = new Harness();
    harness.engine.sshLabels.set('ssh1', 'alice@example.com:22');
    harness.engine.script = callScript(() => {
      throw new Error('Permission denied: /root');
    });
    await expect(
      harness.invoke('transfer:fs:list', { connectionId: 'ssh1', path: '/root' }),
    ).rejects.toThrow('Permission denied: /root');
  });

  it('gives up when the engine does not answer in time', async () => {
    harness = new Harness({ callTimeoutMs: 20 });
    harness.engine.sshLabels.set('ssh1', 'alice@example.com:22');
    await expect(
      harness.invoke('transfer:fs:list', { connectionId: 'ssh1', path: '/' }),
    ).rejects.toThrow(/did not answer in time/);
  });

  it('refuses connections it does not know', async () => {
    harness = new Harness();
    await expect(
      harness.invoke('transfer:fs:list', { connectionId: 'nobody', path: '/' }),
    ).rejects.toThrow('Unknown connection');
    expect(harness.engine.ofType('call')).toHaveLength(0);
  });

  it('fails pending calls when the process crashes', async () => {
    harness = new Harness();
    harness.engine.sshLabels.set('ssh1', 'alice@example.com:22');
    const pending = harness.invoke('transfer:fs:list', { connectionId: 'ssh1', path: '/' });
    await tick();
    harness.engine.crash();
    await expect(pending).rejects.toThrow(/stopped unexpectedly/);
  });
});

describe('transfer:local:*', () => {
  it('lists a granted folder, folders first, with symlinks as symlinks', async () => {
    harness = new Harness();
    const folder = join(harness.root, 'local');
    mkdirSync(join(folder, 'zeta'), { recursive: true });
    writeFileSync(join(folder, 'Alpha.txt'), 'hello');
    symlinkSync(join(folder, 'zeta'), join(folder, 'link'));
    const listed = await harness.invoke('transfer:local:list', { path: folder });
    expect(listed.path).toBe(folder);
    expect(listed.entries.map((entry) => [entry.name, entry.type, entry.size])).toEqual([
      ['zeta', 'directory', 0],
      ['Alpha.txt', 'file', 5],
      ['link', 'symlink', 0],
    ]);
  });

  it('refuses folders that were not granted', async () => {
    harness = new Harness({ allowed: () => false });
    await expect(harness.invoke('transfer:local:list', { path: harness.root })).rejects.toThrow(
      /not open in the app/,
    );
  });

  it('grants a picked folder and passes a granted start folder only', async () => {
    const starts: (string | undefined)[] = [];
    harness = new Harness({
      allowed: (path) => path === '/granted',
      pickFolder: async (_windowId, defaultPath) => {
        starts.push(defaultPath);
        return '/picked';
      },
    });
    expect(await harness.invoke('transfer:local:pickFolder', { defaultPath: '/granted' })).toEqual({
      path: '/picked',
    });
    await harness.invoke('transfer:local:pickFolder', { defaultPath: '/secret' });
    expect(starts).toEqual(['/granted', undefined]);
    expect(harness.granted).toEqual(['/picked', '/picked']);
  });
});

describe('transfer:queue:*', () => {
  it('checks local paths, labels SSH servers and posts queueAdd', async () => {
    harness = new Harness({ allowed: (path) => path.startsWith('/home/alice') });
    harness.engine.sshLabels.set('ssh1', 'alice@example.com:22');
    const { batchId } = await harness.invoke('transfer:queue:add', {
      connectionId: 'ssh1',
      direction: 'upload',
      sources: ['/home/alice/a.txt'],
      targetDir: '/srv',
    });
    expect(harness.engine.ofType('queueAdd')).toEqual([
      {
        type: 'queueAdd',
        batchId,
        connectionId: 'ssh1',
        server: 'alice@example.com:22 (SFTP)',
        direction: 'upload',
        sources: ['/home/alice/a.txt'],
        targetDir: '/srv',
      },
    ]);
    await expect(
      harness.invoke('transfer:queue:add', {
        connectionId: 'ssh1',
        direction: 'upload',
        sources: ['/home/alice/a.txt', '/etc/passwd'],
        targetDir: '/srv',
      }),
    ).rejects.toThrow(/not open in the app/);
    await expect(
      harness.invoke('transfer:queue:add', {
        connectionId: 'ssh1',
        direction: 'download',
        sources: ['/srv/a.txt'],
        targetDir: '/tmp',
      }),
    ).rejects.toThrow(/not open in the app/);
    await expect(
      harness.invoke('transfer:queue:add', {
        connectionId: 'gone',
        direction: 'download',
        sources: ['/srv/a.txt'],
        targetDir: '/home/alice',
      }),
    ).rejects.toThrow('Unknown connection');
    expect(harness.engine.ofType('queueAdd')).toHaveLength(1);
  });

  it('starts from a snapshot and relays changes to every window', async () => {
    harness = new Harness({ windows: [1, 2] });
    harness.engine.script = (request, engine) => {
      if (request.type === 'queueSnapshot') {
        engine.emit({ type: 'queue', jobs: [job()], removed: [], snapshot: true });
      }
    };
    expect(await harness.invoke('transfer:queue:list', undefined)).toEqual([]);
    await harness.waitFor('transfer:queue');
    expect(await harness.invoke('transfer:queue:list', undefined)).toEqual([job()]);

    harness.engine.emit({
      type: 'queue',
      jobs: [job({ state: 'running', bytesDone: 5 })],
      removed: [],
      snapshot: false,
    });
    await harness.waitFor('transfer:queue', (change) => change.jobs[0]?.state === 'running');
    const relayed = harness.events.filter((event) => event.channel === 'transfer:queue');
    expect(relayed.map((event) => event.windowId)).toEqual([1, 2, 1, 2]);

    harness.engine.emit({ type: 'queue', jobs: [], removed: [], snapshot: true });
    await harness.waitFor('transfer:queue', (change) => change.removed.includes('job1'));
    expect(await harness.invoke('transfer:queue:list', undefined)).toEqual([]);
  });

  it('passes queue actions on', async () => {
    harness = new Harness();
    await harness.invoke('transfer:queue:control', { action: 'pause', jobIds: ['job1'] });
    await harness.invoke('transfer:queue:control', { action: 'retry' });
    expect(harness.engine.ofType('queueControl')).toEqual([
      { type: 'queueControl', action: 'pause', jobIds: ['job1'] },
      { type: 'queueControl', action: 'retry' },
    ]);
  });

  it('rebinds jobs only to a live connection main matched to the ended one', async () => {
    harness = new Harness();
    harness.engine.sameTargets.add('ssh-old>ssh-new@1');
    expect(
      await harness.invoke('transfer:queue:rebind', { from: 'ssh-old', to: 'ssh-new' }),
    ).toEqual({ rebound: true });
    expect(
      await harness.invoke('transfer:queue:rebind', { from: 'ssh-old', to: 'ssh-other' }),
    ).toEqual({ rebound: false });
    expect(
      await harness.invoke('transfer:queue:rebind', { from: 'ssh-new', to: 'ssh-old' }),
    ).toEqual({ rebound: false });
    // Main passes the asking window, so another window gets no match.
    expect(
      await harness.invoke('transfer:queue:rebind', { from: 'ssh-old', to: 'ssh-new' }, 2),
    ).toEqual({ rebound: false });
    expect(harness.engine.ofType('queueRebind')).toEqual([
      { type: 'queueRebind', from: 'ssh-old', to: 'ssh-new' },
    ]);
  });

  it('keeps jobs of a crashed process as failed until they are removed', async () => {
    harness = new Harness();
    harness.engine.emit({
      type: 'queue',
      jobs: [job({ state: 'running' })],
      removed: [],
      snapshot: false,
    });
    await harness.invoke('transfer:queue:list', undefined);
    await harness.waitFor('transfer:queue');
    harness.engine.crash();
    const failed = await harness.waitFor(
      'transfer:queue',
      (change) => change.jobs[0]?.state === 'error',
    );
    expect(failed.jobs[0]?.error).toMatch(/stopped unexpectedly/);

    // The restarted engine knows nothing about the job. It stays listed.
    harness.engine.script = (request, engine) => {
      if (request.type === 'queueSnapshot') {
        engine.emit({ type: 'queue', jobs: [], removed: [], snapshot: true });
      }
    };
    await harness.invoke('transfer:queue:list', undefined);
    await tick();
    await tick();
    expect((await harness.invoke('transfer:queue:list', undefined)).map((j) => j.state)).toEqual([
      'error',
    ]);
    await harness.invoke('transfer:queue:control', { action: 'remove' });
    expect(await harness.invoke('transfer:queue:list', undefined)).toEqual([]);
    expect(harness.eventsOn('transfer:queue').at(-1)?.removed).toEqual(['job1']);
  });
});

describe('settings', () => {
  it('sends configure on first use and again when a setting changes', async () => {
    harness = new Harness();
    await harness.invoke('transfer:queue:list', undefined);
    expect(harness.engine.ofType('configure')).toEqual([
      { type: 'configure', maxConnectionsPerServer: 2, retries: 3 },
    ]);
    harness.settings.set('transfer.retries', 5);
    expect(harness.engine.ofType('configure').at(-1)).toEqual({
      type: 'configure',
      maxConnectionsPerServer: 2,
      retries: 5,
    });
  });
});
