import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventChannel, SshProfile } from '@boafodesk/contracts';
import type { HostRequest } from '../host/protocol';
import * as config from '../config';
import { ConnectionManager } from './connection-manager';
import {
  chooseAgent,
  configContext,
  expandGlob,
  segmentPattern,
  WINDOWS_AGENT_PIPE,
} from './environment';
import { KnownHostsStore } from './known-hosts';
import { PlanBuilder, tabTitle } from './plan';
import { ProfileStore } from './profile-store';
import type { SshParser } from './parser';
import { MemorySecretStore } from './test-support/harness';
import { knownHostsParser } from './test-support/parser';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kd-ssh-unit-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function profile(id: string, name: string): SshProfile {
  return {
    id,
    name,
    folder: '',
    host: 'example.org',
    port: 22,
    useAgent: true,
    jumpHosts: [],
    forwards: [],
    keepAliveInterval: 30,
    hasPassword: false,
    hasPassphrase: false,
  };
}

describe('expandGlob', () => {
  it('matches * and ? in the last segment, skips dot files and folders, and sorts', () => {
    const folder = join(root, '.ssh', 'config.d');
    mkdirSync(join(folder, 'sub'), { recursive: true });
    for (const name of ['b.conf', 'a.conf', '.hidden.conf', 'c.txt', 'x1.conf'])
      writeFileSync(join(folder, name), '');
    expect(expandGlob('config.d/*.conf', root)).toEqual([
      join(folder, 'a.conf'),
      join(folder, 'b.conf'),
      join(folder, 'x1.conf'),
    ]);
    expect(expandGlob(join(folder, '?.conf'), root)).toEqual([
      join(folder, 'a.conf'),
      join(folder, 'b.conf'),
    ]);
    expect(expandGlob(join(root, 'missing', '*'), root)).toEqual([]);
    expect(expandGlob('plain', root)).toEqual([join(root, '.ssh', 'plain')]);
  });

  it('escapes regular expression characters', () => {
    expect(segmentPattern('a+b(*).c').test('a+b(x).c')).toBe(true);
    expect(segmentPattern('a+b(*).c').test('aab(x).c')).toBe(false);
  });
});

describe('chooseAgent', () => {
  it('uses SSH_AUTH_SOCK on Unix and honors IdentityAgent', () => {
    expect(chooseAgent(undefined, 'linux', { SSH_AUTH_SOCK: '/tmp/agent' })).toBe('/tmp/agent');
    expect(chooseAgent(undefined, 'darwin', {})).toBeUndefined();
    expect(chooseAgent('none', 'linux', { SSH_AUTH_SOCK: '/tmp/agent' })).toBeUndefined();
    expect(chooseAgent('/run/other.sock', 'linux', {})).toBe('/run/other.sock');
    expect(chooseAgent('$MY_SOCK', 'linux', { MY_SOCK: '/tmp/mine' })).toBe('/tmp/mine');
  });

  it('prefers the Windows OpenSSH agent pipe and falls back to Pageant', () => {
    expect(chooseAgent(undefined, 'win32', {}, () => true)).toBe(WINDOWS_AGENT_PIPE);
    expect(chooseAgent(undefined, 'win32', {}, () => false)).toBe('pageant');
  });
});

describe('ProfileStore', () => {
  it('saves, flags, imports without name clashes and deletes', async () => {
    const file = join(root, 'ssh-profiles.json');
    const store = new ProfileStore(file);
    await store.save(profile('a', 'alpha'), { hasPassword: true, hasPassphrase: false });
    expect((await store.get('a'))?.hasPassword).toBe(true);
    await store.setFlags('a', { hasPassphrase: true });
    const result = await store.addNew([profile('b', 'alpha'), profile('c', 'gamma')]);
    expect(result).toEqual({ added: 1, taken: ['alpha'] });

    const reread = new ProfileStore(file);
    expect((await reread.list()).map((p) => [p.id, p.hasPassword, p.hasPassphrase])).toEqual([
      ['a', true, true],
      ['c', false, false],
    ]);
    expect(await reread.delete('a')).toBe(true);
    expect((await reread.list()).map((p) => p.id)).toEqual(['c']);
  });

  it('moves a corrupt file aside, reports it once and starts empty', async () => {
    const file = join(root, 'ssh-profiles.json');
    writeFileSync(file, '{ not json');
    const store = new ProfileStore(file, () => 42);
    await expect(store.list()).rejects.toThrow(/damaged and was moved to .*corrupt-42/);
    expect(readFileSync(`${file}.corrupt-42`, 'utf8')).toBe('{ not json');
    expect(await store.list()).toEqual([]);
    await store.save(profile('a', 'alpha'), { hasPassword: false, hasPassphrase: false });
    expect((await new ProfileStore(file).list()).map((p) => p.id)).toEqual(['a']);
  });

  it('moves aside a JSON file that is not a profiles file', async () => {
    const file = join(root, 'ssh-profiles.json');
    writeFileSync(file, '[1, 2]');
    const store = new ProfileStore(file, () => 7);
    await expect(store.list()).rejects.toThrow(/moved to/);
    expect(existsSync(`${file}.corrupt-7`)).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it('leaves a file from a newer version alone', async () => {
    const file = join(root, 'ssh-profiles.json');
    writeFileSync(file, '{"version": 2, "profiles": []}');
    const store = new ProfileStore(file);
    await expect(store.list()).rejects.toThrow(/newer version/);
    await expect(
      store.save(profile('a', 'alpha'), { hasPassword: false, hasPassphrase: false }),
    ).rejects.toThrow(/newer version/);
    expect(readFileSync(file, 'utf8')).toBe('{"version": 2, "profiles": []}');
  });

  it('keeps a copy of the file before dropping invalid profiles', async () => {
    const file = join(root, 'ssh-profiles.json');
    const original = JSON.stringify({ version: 1, profiles: [{ id: 'x' }, profile('b', 'beta')] });
    writeFileSync(file, original);
    const store = new ProfileStore(file);
    expect((await store.list()).map((p) => p.id)).toEqual(['b']);
    await store.delete('b');
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe(original);
  });
});

describe('ConnectionManager', () => {
  function setup(parser: SshParser = knownHostsParser()): {
    manager: ConnectionManager;
    posted: HostRequest[];
    sent: [number, EventChannel, unknown][];
  } {
    const posted: HostRequest[] = [];
    const sent: [number, EventChannel, unknown][] = [];
    let next = 0;
    const manager = new ConnectionManager({
      post: (request) => posted.push(request),
      send: (windowId, channel, payload) => sent.push([windowId, channel, payload]),
      knownHosts: new KnownHostsStore(join(root, 'known_hosts'), [], parser),
      secrets: () => new MemorySecretStore(),
      onSecretSaved: async () => undefined,
      newId: () => `id${next++}`,
    });
    return { manager, posted, sent };
  }

  const plan = {
    hops: [],
    keepaliveIntervalMs: 0,
    cols: 80,
    rows: 24,
    forwards: [],
    shell: true,
  };
  const hops = [
    {
      label: 'u@h:22',
      host: 'h',
      port: 22,
      username: 'u',
      profileId: undefined,
      knownHostsFiles: [],
    },
  ];

  it('accepts input only from the attached window', () => {
    const { manager, posted } = setup();
    const id = manager.open(plan, hops, 1);
    expect(() => manager.write(id, 'x', 2)).toThrow(/another window/);
    manager.attach(id, 2);
    manager.write(id, 'x', 2);
    expect(posted).toContainEqual({ type: 'write', id, data: 'x' });
    expect(() => manager.write(id, 'x', 1)).toThrow(/another window/);
  });

  it('keeps scrollback and the open prompt for a window that attaches later', async () => {
    const { manager, posted, sent } = setup();
    const id = manager.open(plan, hops, 1);
    manager.onHostEvent({ type: 'data', id, data: 'hello ' });
    manager.onHostEvent({ type: 'data', id, data: 'world' });
    manager.onHostEvent({
      type: 'ask',
      id,
      requestId: 'r1',
      hopIndex: 0,
      question: { kind: 'password' },
    });
    const attached = manager.attach(id, 3);
    expect(attached?.scrollback).toBe('hello world');
    expect(attached?.pendingPrompt?.prompt).toEqual({
      kind: 'password',
      hop: 'u@h:22',
      canSave: false,
      retry: false,
    });
    expect(sent.filter(([, channel]) => channel === 'ssh:prompt')).toHaveLength(1);

    const promptId = attached?.pendingPrompt?.promptId ?? '';
    await expect(manager.answer(id, promptId, { kind: 'answers', values: [] }, 3)).rejects.toThrow(
      /does not fit/,
    );
    await manager.answer(id, promptId, { kind: 'secret', value: 'pw', save: false }, 3);
    expect(posted).toContainEqual({
      type: 'reply',
      requestId: 'r1',
      reply: { kind: 'secret', value: 'pw' },
    });
    expect(manager.attach(id, 3)?.pendingPrompt).toBeNull();
  });

  it('refuses a host key it cannot check', () => {
    const { manager, posted, sent } = setup({
      ...knownHostsParser(),
      parseKnownHosts: () => {
        throw new Error('parser failed');
      },
    });
    const id = manager.open(plan, hops, 1);
    manager.onHostEvent({
      type: 'hostKey',
      id,
      requestId: 'k',
      hopIndex: 0,
      keyType: 'ssh-ed25519',
      key: new Uint8Array([1]),
    });
    expect(posted).toContainEqual({
      type: 'reply',
      requestId: 'k',
      reply: { kind: 'hostKey', accept: false },
    });
    const errors = sent.filter(
      ([, channel, payload]) =>
        channel === 'ssh:status' && (payload as { state: string }).state === 'error',
    );
    expect(errors).toHaveLength(1);
  });

  it('matches a live connection to an ended one by target and verified host key', async () => {
    const { manager } = setup();
    const key = new Uint8Array([1, 2, 3]);
    const connect = async (hopList = hops, hostKey = key, ready = true): Promise<string> => {
      const id = manager.open(plan, hopList, 1);
      manager.onHostEvent({
        type: 'hostKey',
        id,
        requestId: `k-${id}`,
        hopIndex: 0,
        keyType: 'ssh-ed25519',
        key: hostKey,
      });
      const prompt = manager.attach(id, 1)?.pendingPrompt;
      if (prompt) await manager.answer(id, prompt.promptId, { kind: 'host-key', accept: true }, 1);
      if (ready) manager.onHostEvent({ type: 'status', id, state: 'ready' });
      return id;
    };
    const first = await connect();
    const second = await connect();
    // The old connection must have ended.
    expect(manager.sameTarget(first, second, 1)).toBe(false);
    manager.onHostEvent({ type: 'closed', id: first });
    expect(manager.sameTarget(first, second, 1)).toBe(true);
    // Only the window that owned both may move the jobs.
    expect(manager.sameTarget(first, second, 2)).toBe(false);
    manager.attach(second, 2);
    expect(manager.sameTarget(first, second, 2)).toBe(false);
    expect(manager.sameTarget(first, second, 1)).toBe(false);
    manager.attach(second, 1);
    expect(manager.sameTarget(first, second, 1)).toBe(true);
    expect(manager.sameTarget(second, first, 1)).toBe(false);
    expect(manager.sameTarget('unknown', second, 1)).toBe(false);
    expect(manager.sameTarget(first, first, 1)).toBe(false);

    const otherUser = await connect([
      {
        label: 'v@h:22',
        host: 'h',
        port: 22,
        username: 'v',
        profileId: undefined,
        knownHostsFiles: [],
      },
    ]);
    expect(manager.sameTarget(first, otherUser, 1)).toBe(false);
    const notReady = await connect(hops, key, false);
    expect(manager.sameTarget(first, notReady, 1)).toBe(false);
    // A server that now shows another key, accepted after the old entry went away.
    rmSync(join(root, 'known_hosts'));
    const otherKey = await connect(hops, new Uint8Array([9, 9, 9]));
    expect(manager.sameTarget(first, otherKey, 1)).toBe(false);
    // No key was ever checked for this one.
    const unchecked = manager.open(plan, hops, 1);
    manager.onHostEvent({ type: 'status', id: unchecked, state: 'ready' });
    expect(manager.sameTarget(first, unchecked, 1)).toBe(false);
  });

  it('does not match an ended connection that no window owned', async () => {
    const { manager } = setup();
    const connect = async (): Promise<string> => {
      const id = manager.open(plan, hops, 1);
      manager.onHostEvent({
        type: 'hostKey',
        id,
        requestId: `k-${id}`,
        hopIndex: 0,
        keyType: 'ssh-ed25519',
        key: new Uint8Array([1, 2, 3]),
      });
      const prompt = manager.attach(id, 1)?.pendingPrompt;
      if (prompt) await manager.answer(id, prompt.promptId, { kind: 'host-key', accept: true }, 1);
      manager.onHostEvent({ type: 'status', id, state: 'ready' });
      return id;
    };
    const first = await connect();
    manager.detachWindow(1);
    manager.onHostEvent({ type: 'closed', id: first });
    const second = await connect();
    expect(manager.sameTarget(first, second, 1)).toBe(false);
  });

  it('fails every connection and call when the host process crashes', async () => {
    const { manager, sent } = setup();
    const id = manager.open(plan, hops, 1);
    const call = manager.realpath(id, '.');
    manager.onHostCrash();
    await expect(call).rejects.toThrow(/stopped unexpectedly/);
    expect(sent).toContainEqual([
      1,
      'ssh:status',
      { connectionId: id, state: 'error', message: 'The SSH process stopped unexpectedly' },
    ]);
    expect(manager.has(id)).toBe(false);
  });
});

describe('tabTitle', () => {
  it('adds the port only when it is not 22', () => {
    expect(tabTitle('me', 'box', 22)).toBe('me@box');
    expect(tabTitle('me', 'box', 2222)).toBe('me@box:2222');
    expect(tabTitle('me', '::1', 2222)).toBe('me@[::1]:2222');
  });
});

describe('PlanBuilder', () => {
  it('skips identity files from the config that do not exist', async () => {
    const home = join(root, 'home');
    mkdirSync(join(home, '.ssh'), { recursive: true });
    const present = join(home, '.ssh', 'id_ed25519');
    writeFileSync(present, 'key');
    const configPath = join(home, '.ssh', 'config');
    writeFileSync(configPath, 'Host box\n  HostName box.example.org\n');
    const builder = new PlanBuilder({
      parser: config,
      configPath,
      context: configContext(home),
      homedir: home,
      defaultUser: 'me',
      getProfile: () => Promise.resolve(null),
      secrets: () => null,
      agentFor: () => undefined,
      exists: (path) => existsSync(path),
      newId: () => 'id',
    });
    const { plan } = await builder.build({ host: 'box' }, 80, 24);
    expect(plan.hops[0]?.identityFiles).toEqual([present]);
  });

  it('leaves the profile forwards out of a duplicate tab plan', async () => {
    const withForward: SshProfile = {
      ...profile('p1', 'Box'),
      forwards: [
        { type: 'local', bindHost: '127.0.0.1', bindPort: 8080, destHost: 'db', destPort: 5432 },
      ],
    };
    const builder = new PlanBuilder({
      parser: config,
      configPath: join(root, 'no-config'),
      context: configContext(root),
      homedir: root,
      defaultUser: 'me',
      getProfile: () => Promise.resolve(withForward),
      secrets: () => null,
      agentFor: () => undefined,
      exists: () => false,
      newId: () => 'id',
    });
    const original = await builder.build({ profileId: 'p1' }, 80, 24);
    expect(original.plan.forwards.map((entry) => entry.spec)).toEqual(withForward.forwards);
    const duplicate = await builder.build({ profileId: 'p1' }, 80, 24, true, false);
    expect(duplicate.plan.forwards).toEqual([]);
    expect(duplicate.plan.shell).toBe(true);
    expect(duplicate.plan.hops).toEqual(original.plan.hops);
  });

  it('tries a quick connect key file first, even one that does not exist', async () => {
    const home = join(root, 'home-key');
    mkdirSync(join(home, '.ssh'), { recursive: true });
    const present = join(home, '.ssh', 'id_ed25519');
    writeFileSync(present, 'key');
    const builder = new PlanBuilder({
      parser: config,
      configPath: join(home, '.ssh', 'config'),
      context: configContext(home),
      homedir: home,
      defaultUser: 'me',
      getProfile: () => Promise.resolve(null),
      secrets: () => null,
      agentFor: () => undefined,
      exists: (path) => existsSync(path),
      newId: () => 'id',
    });
    const named = await builder.build({ host: 'box', identityFile: '~/keys/server.pem' }, 80, 24);
    expect(named.plan.hops[0]?.identityFiles).toEqual([join(home, 'keys', 'server.pem'), present]);
    expect(named.plan.hops[0]?.keyFirst).toBe(true);
    const plain = await builder.build({ host: 'box' }, 80, 24);
    expect(plain.plan.hops[0]?.keyFirst).toBeUndefined();
  });

  it('marks a profile with a key file as key first', async () => {
    const withKey: SshProfile = { ...profile('p1', 'Box'), identityFile: join(root, 'k.pem') };
    const builder = new PlanBuilder({
      parser: config,
      configPath: join(root, 'no-config'),
      context: configContext(root),
      homedir: root,
      defaultUser: 'me',
      getProfile: () => Promise.resolve(withKey),
      secrets: () => null,
      agentFor: () => undefined,
      exists: () => false,
      newId: () => 'id',
    });
    const { plan } = await builder.build({ profileId: 'p1' }, 80, 24);
    expect(plan.hops[0]?.keyFirst).toBe(true);
  });
});
