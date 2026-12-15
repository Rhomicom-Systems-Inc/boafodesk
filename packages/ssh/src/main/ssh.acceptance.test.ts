import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { createServer, get as httpGet, type Server as HttpServer } from 'node:http';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteHostExtensionContext, SshProfile } from '@boafodesk/contracts';
import { Harness } from './test-support/harness';
import {
  generateHostKey,
  knownHostsLine,
  startTestServer,
  type TestServer,
} from './test-support/ssh-server';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function server(...args: Parameters<typeof startTestServer>): Promise<TestServer> {
  const started = await startTestServer(...args);
  cleanups.push(() => started.close());
  return started;
}

function harness(...args: ConstructorParameters<typeof Harness>): Harness {
  const created = new Harness(...args);
  cleanups.push(() => created.dispose());
  return created;
}

function profile(
  id: string,
  port: number,
  username: string,
  extra: Partial<SshProfile> = {},
): SshProfile {
  return {
    id,
    name: id,
    folder: '',
    host: '127.0.0.1',
    port,
    username,
    useAgent: false,
    jumpHosts: [],
    forwards: [],
    keepAliveInterval: 0,
    hasPassword: false,
    hasPassphrase: false,
    ...extra,
  };
}

/** Writes lines to Boafodesk's own known_hosts, so those servers are trusted. */
function trust(h: Harness, ...servers: TestServer[]): void {
  mkdirSync(h.userData, { recursive: true });
  writeFileSync(
    join(h.userData, 'known_hosts'),
    servers.map((s) => knownHostsLine(s.port, s.hostKey)).join(''),
  );
}

/** An empty folder for a test server's SFTP root, removed after the test. */
function emptyFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kd-ssh-root-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function httpServer(body: string): Promise<number> {
  const http: HttpServer = createServer((_req, res) => res.end(body));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())));
  return (http.address() as AddressInfo).port;
}

function fetchText(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    httpGet({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve(text));
    }).on('error', reject);
  });
}

/** A plain HTTP GET through a SOCKS5 proxy, using a domain-name address. */
function fetchViaSocks(proxyPort: number, host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = netConnect(proxyPort, '127.0.0.1');
    let stage = 0;
    let received = Buffer.alloc(0);
    socket.on('error', reject);
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])));
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (stage === 0 && received.length >= 2) {
        if (received[1] !== 0) return reject(new Error('SOCKS method refused'));
        received = received.subarray(2);
        stage = 1;
        const name = Buffer.from(host);
        const request = Buffer.concat([
          Buffer.from([5, 1, 0, 3, name.length]),
          name,
          Buffer.from([port >> 8, port & 0xff]),
        ]);
        socket.write(request);
      }
      if (stage === 1 && received.length >= 10) {
        if (received[1] !== 0) return reject(new Error(`SOCKS reply ${received[1]}`));
        received = received.subarray(10);
        stage = 2;
        socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      }
    });
    socket.on('end', () => {
      const text = received.toString('utf8');
      resolve(text.slice(text.indexOf('\r\n\r\n') + 4));
    });
  });
}

/**
 * A PKCS#8 Ed25519 key file ("BEGIN PRIVATE KEY", as openssl writes it) and
 * its authorized_keys line.
 */
function pkcs8KeyFile(dir: string): { path: string; publicKey: string } {
  const pair = generateKeyPairSync('ed25519');
  const path = join(dir, 'server.pem');
  writeFileSync(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const raw = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x ?? '', 'base64url');
  const field = (bytes: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([length, bytes]);
  };
  const blob = Buffer.concat([field(Buffer.from('ssh-ed25519')), field(raw)]);
  return { path, publicKey: `ssh-ed25519 ${blob.toString('base64')}` };
}

async function connectReady(h: Harness, profileId: string): Promise<string> {
  const { connectionId } = await h.invoke('ssh:connect', {
    target: { profileId },
    cols: 80,
    rows: 24,
  });
  await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'ready');
  return connectionId;
}

describe('SSH acceptance', () => {
  it('connects through a jump host to a target with keyboard-interactive auth and runs a shell', async () => {
    const jump = await server({ users: { hopper: { password: 'jump-pass-1' } } });
    const target = await server({ users: { alice: { keyboard: ['123456'] } } });
    const h = harness();
    trust(h, jump, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('jump', jump.port, 'hopper'),
      password: 'jump-pass-1',
    });
    await h.invoke('ssh:profiles:save', {
      profile: profile('target', target.port, 'alice', {
        jumpHosts: [{ host: '127.0.0.1', port: jump.port, profileId: 'jump' }],
      }),
    });

    const { connectionId, title } = await h.invoke('ssh:connect', {
      target: { profileId: 'target' },
      cols: 80,
      rows: 24,
    });
    expect(title).toBe(`alice@127.0.0.1:${target.port}`);
    const prompt = await h.waitFor('ssh:prompt', (p) => p.connectionId === connectionId);
    expect(prompt.prompt).toMatchObject({
      kind: 'keyboard-interactive',
      hop: `alice@127.0.0.1:${target.port}`,
      questions: [{ text: 'Code 1: ', echo: false }],
    });
    await h.invoke('ssh:answer', {
      connectionId,
      promptId: prompt.promptId,
      answer: { kind: 'answers', values: ['123456'] },
    });
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'ready');
    await h.invoke('ssh:write', { connectionId, data: 'uname\n' });
    await h.waitFor(
      'ssh:data',
      (d) => d.connectionId === connectionId && d.data.includes('out:uname'),
    );

    // The jump host used its saved password: no password prompt was shown.
    const prompts = h.events.filter((e) => e.channel === 'ssh:prompt');
    expect(prompts).toHaveLength(1);
    expect(jump.authAttempts).toContain('password');
    expect(target.authAttempts).toContain('keyboard-interactive');

    const attached = await h.invoke('ssh:attach', { connectionId }, 2);
    expect(attached?.scrollback).toContain('welcome');
    await expect(h.invoke('ssh:write', { connectionId, data: 'x' }, 1)).rejects.toThrow(
      /another window/,
    );
    await h.invoke('ssh:disconnect', { connectionId }, 2);
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'closed');
  });

  it('refuses a changed host key, reports file and line, and attempts no auth', async () => {
    const target = await server({ users: { alice: { password: 'pw' } } });
    const h = harness();
    const shared = join(h.home, '.ssh', 'known_hosts');
    mkdirSync(join(h.home, '.ssh'), { recursive: true });
    writeFileSync(shared, `# comment\n${knownHostsLine(target.port, generateHostKey())}`);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });

    const { connectionId } = await h.invoke('ssh:connect', {
      target: { profileId: 't' },
      cols: 80,
      rows: 24,
    });
    const status = await h.waitFor(
      'ssh:status',
      (s) => s.connectionId === connectionId && s.state === 'error',
    );
    expect(status.hostKeyMismatch).toMatchObject({
      hop: `alice@127.0.0.1:${target.port}`,
      keyType: 'ssh-ed25519',
      file: shared,
      line: 2,
      reason: 'changed',
    });
    expect(status.message).toContain(`${shared}, line 2`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(target.authAttempts).toEqual([]);
    expect(h.events.filter((e) => e.channel === 'ssh:prompt')).toEqual([]);
    expect(existsSync(join(h.userData, 'known_hosts'))).toBe(false);
  });

  it("accepts an unknown host key only after the user agrees, and stores it in Boafodesk's file only", async () => {
    const target = await server({ users: { alice: { password: 'typed-pass-77' } } });
    const h = harness();
    const shared = join(h.home, '.ssh', 'known_hosts');
    await h.invoke('ssh:profiles:save', { profile: profile('t', target.port, 'alice') });

    const { connectionId } = await h.invoke('ssh:connect', {
      target: { profileId: 't' },
      cols: 80,
      rows: 24,
    });
    const hostPrompt = await h.waitFor('ssh:prompt', (p) => p.connectionId === connectionId);
    expect(hostPrompt.prompt).toMatchObject({ kind: 'host-key-unknown', keyType: 'ssh-ed25519' });
    expect(hostPrompt.prompt.kind === 'host-key-unknown' && hostPrompt.prompt.fingerprint).toMatch(
      /^SHA256:/,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(target.authAttempts).toEqual([]);
    expect(existsSync(join(h.userData, 'known_hosts'))).toBe(false);

    await h.invoke('ssh:answer', {
      connectionId,
      promptId: hostPrompt.promptId,
      answer: { kind: 'host-key', accept: true },
    });
    const passwordPrompt = await h.waitFor(
      'ssh:prompt',
      (p) => p.connectionId === connectionId && p.prompt.kind === 'password',
    );
    expect(passwordPrompt.prompt).toMatchObject({ canSave: true });
    await h.invoke('ssh:answer', {
      connectionId,
      promptId: passwordPrompt.promptId,
      answer: { kind: 'secret', value: 'typed-pass-77', save: true },
    });
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'ready');

    const own = readFileSync(join(h.userData, 'known_hosts'), 'utf8');
    expect(own).toContain(target.hostKey.blob.toString('base64'));
    expect(existsSync(shared)).toBe(false);

    // The typed password was saved only after it worked, and only to the SecretStore.
    await h.waitFor('ssh:profilesChanged', () => h.secrets.values.has('ssh:t:password'));
    expect(h.secrets.values.get('ssh:t:password')).toBe('typed-pass-77');
    const [saved] = await h.invoke('ssh:profiles:list', undefined);
    expect(saved?.hasPassword).toBe(true);

    // A second connection matches the stored key without asking.
    const second = await connectReady(h, 't');
    expect(
      h.events.filter(
        (e) =>
          e.channel === 'ssh:prompt' &&
          (e.payload as { connectionId: string }).connectionId === second,
      ),
    ).toEqual([]);
  });

  it('ends the attempt when the user rejects an unknown host key', async () => {
    const target = await server({ users: { alice: { password: 'pw' } } });
    const h = harness();
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const { connectionId } = await h.invoke('ssh:connect', {
      target: { profileId: 't' },
      cols: 80,
      rows: 24,
    });
    const prompt = await h.waitFor('ssh:prompt', (p) => p.connectionId === connectionId);
    await h.invoke('ssh:answer', {
      connectionId,
      promptId: prompt.promptId,
      answer: { kind: 'host-key', accept: false },
    });
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'error');
    expect(target.authAttempts).toEqual([]);
    expect(existsSync(join(h.userData, 'known_hosts'))).toBe(false);
  });

  it('fetches from a local HTTP server through a local forward and a dynamic SOCKS5 forward', async () => {
    const httpPort = await httpServer('hello through ssh');
    const target = await server({ users: { alice: { password: 'pw' } } });
    const h = harness();
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const connectionId = await connectReady(h, 't');

    const local = await h.invoke('ssh:forward:start', {
      connectionId,
      spec: { type: 'local', bindPort: 0, destHost: '127.0.0.1', destPort: httpPort },
    });
    expect(local.state).toBe('listening');
    expect(local.spec.bindHost).toBe('127.0.0.1');
    expect(local.boundPort).toBeGreaterThan(0);
    expect(await fetchText(local.boundPort ?? 0)).toBe('hello through ssh');

    const dynamic = await h.invoke('ssh:forward:start', {
      connectionId,
      spec: { type: 'dynamic', bindPort: 0 },
    });
    expect(dynamic.state).toBe('listening');
    expect(await fetchViaSocks(dynamic.boundPort ?? 0, 'localhost', httpPort)).toBe(
      'hello through ssh',
    );

    expect(
      await h.invoke('ssh:forward:link', { connectionId, forwardId: local.forwardId }),
    ).toEqual({ kind: 'http', text: `http://127.0.0.1:${local.boundPort}/` });
    await expect(
      h.invoke('ssh:forward:link', { connectionId, forwardId: local.forwardId }, 2),
    ).rejects.toThrow('not open in this window');
    expect(
      await h.invoke('ssh:forward:link', { connectionId, forwardId: dynamic.forwardId }),
    ).toEqual({ kind: 'socks', text: `127.0.0.1:${dynamic.boundPort}` });

    const listed = await h.invoke('ssh:forward:list', { connectionId });
    expect(listed.map((f) => f.forwardId).sort()).toEqual(
      [local.forwardId, dynamic.forwardId].sort(),
    );
    await h.invoke('ssh:forward:stop', { connectionId, forwardId: local.forwardId });
    await expect(fetchText(local.boundPort ?? 0)).rejects.toThrow();
  });

  it('uploads a file and a folder over SFTP and downloads them back', async () => {
    const h = harness();
    const sftpRoot = join(h.root, 'remote');
    mkdirSync(join(sftpRoot, 'incoming'), { recursive: true });
    const target = await server({ users: { alice: { password: 'pw' } }, sftpRoot });
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const connectionId = await connectReady(h, 't');

    const local = join(h.root, 'local');
    const big = Buffer.alloc(300_000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) % 251;
    mkdirSync(join(local, 'folder', 'nested'), { recursive: true });
    writeFileSync(join(local, 'big.bin'), big);
    writeFileSync(join(local, 'folder', 'a.txt'), 'alpha');
    writeFileSync(join(local, 'folder', 'nested', 'b.txt'), 'beta');

    const { transferId } = await h.invoke('sftp:upload', {
      connectionId,
      localPaths: [join(local, 'big.bin'), join(local, 'folder')],
      remoteDir: '/incoming',
    });
    const done = await h.waitFor(
      'sftp:progress',
      (p) => p.transferId === transferId && p.state !== 'running',
    );
    expect(done).toMatchObject({ state: 'done', direction: 'upload', filesDone: 3, filesTotal: 3 });
    expect(readFileSync(join(sftpRoot, 'incoming', 'big.bin')).equals(big)).toBe(true);
    expect(readFileSync(join(sftpRoot, 'incoming', 'folder', 'a.txt'), 'utf8')).toBe('alpha');
    expect(readFileSync(join(sftpRoot, 'incoming', 'folder', 'nested', 'b.txt'), 'utf8')).toBe(
      'beta',
    );

    const listing = await h.invoke('sftp:list', { connectionId, path: '/incoming' });
    expect(listing.entries.map((e) => `${e.name}:${e.type}`).sort()).toEqual([
      'big.bin:file',
      'folder:directory',
    ]);
    expect(await h.invoke('sftp:realpath', { connectionId, path: '.' })).toEqual({ path: '/' });

    const downloads = join(h.root, 'downloads');
    mkdirSync(downloads);
    const downloadId = await h.manager.startTransfer(connectionId, 1, {
      op: 'download',
      remotePaths: ['/incoming/folder'],
      localDir: downloads,
    });
    await h.waitFor('sftp:progress', (p) => p.transferId === downloadId && p.state === 'done');
    expect(readFileSync(join(downloads, 'folder', 'nested', 'b.txt'), 'utf8')).toBe('beta');

    await h.invoke('sftp:rename', {
      connectionId,
      from: '/incoming/big.bin',
      to: '/incoming/moved.bin',
    });
    await h.invoke('sftp:mkdir', { connectionId, path: '/incoming/empty' });
    await h.invoke('sftp:delete', { connectionId, path: '/incoming/folder' });
    expect(readdirSync(join(sftpRoot, 'incoming')).sort()).toEqual(['empty', 'moved.bin']);
  });

  it('refuses uploads of local paths that were not granted', async () => {
    const h = harness({ allowed: () => false });
    const target = await server({ users: { alice: { password: 'pw' } }, sftpRoot: h.root });
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const connectionId = await connectReady(h, 't');
    await expect(
      h.invoke('sftp:upload', {
        connectionId,
        localPaths: [join(h.root, 'secret.txt')],
        remoteDir: '/',
      }),
    ).rejects.toThrow(/not granted/);
  });

  it('returns a null transfer id when the download folder dialog is cancelled', async () => {
    const h = harness({ downloadFolder: null });
    const target = await server({ users: { alice: { password: 'pw' } }, sftpRoot: h.root });
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const connectionId = await connectReady(h, 't');
    expect(await h.invoke('sftp:download', { connectionId, remotePaths: ['/x'] })).toEqual({
      transferId: null,
    });
  });

  it('connects through a ProxyCommand', async () => {
    const target = await server({ users: { alice: { password: 'pw' } } });
    const h = harness();
    trust(h, target);
    const script = join(h.root, 'pipe.cjs');
    writeFileSync(
      script,
      [
        "const net = require('node:net');",
        'const socket = net.connect(Number(process.argv[3]), process.argv[2]);',
        'process.stdin.pipe(socket).pipe(process.stdout);',
        "socket.on('error', (e) => { process.stderr.write(e.message); process.exit(1); });",
      ].join('\n'),
    );
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice', {
        proxyCommand: `"${process.execPath}" "${script}" %h %p`,
      }),
      password: 'pw',
    });
    const connectionId = await connectReady(h, 't');
    await h.invoke('ssh:write', { connectionId, data: 'via proxy\n' });
    await h.waitFor(
      'ssh:data',
      (d) => d.connectionId === connectionId && d.data.includes('out:via proxy'),
    );
  });

  it('never writes a password or passphrase to the profiles file or anywhere in user data', async () => {
    const target = await server({ users: { alice: { password: 'Zq9-password-marker' } } });
    const h = harness();
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'Zq9-password-marker',
      passphrase: 'Zq9-passphrase-marker',
    });
    await connectReady(h, 't');
    const [saved] = await h.invoke('ssh:profiles:list', undefined);
    expect(saved).toMatchObject({ hasPassword: true, hasPassphrase: true });

    const scan = (folder: string): string[] =>
      readdirSync(folder).flatMap((name) => {
        const path = join(folder, name);
        return statSync(path).isDirectory() ? scan(path) : [readFileSync(path, 'utf8')];
      });
    const texts = scan(h.root);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text).not.toContain('Zq9-password-marker');
      expect(text).not.toContain('Zq9-passphrase-marker');
    }
    expect(readFileSync(join(h.userData, 'ssh-profiles.json'), 'utf8')).toContain(
      '"hasPassword": true',
    );

    await h.invoke('ssh:profiles:delete', { id: 't' });
    expect([...h.secrets.values.keys()]).toEqual([]);
  });

  it('disconnects a connection whose window closed when no other window attaches in time', async () => {
    const target = await server({ users: { alice: { password: 'pw' } } });
    const h = harness({ detachGraceMs: 50 });
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const connectionId = await connectReady(h, 't');
    expect(h.hostConnections).toBe(1);
    h.closeWindow(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.hostConnections).toBe(0);
    expect(await h.invoke('ssh:attach', { connectionId }, 2)).toBeNull();
  });

  it('connects without a shell: prompts and host keys as usual, no shell channel, write ignored, attach works', async () => {
    const target = await server({ users: { alice: { password: 'pw' } }, sftpRoot: emptyFolder() });
    const h = harness();
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice', {
        forwards: [
          { type: 'local', bindHost: '127.0.0.1', bindPort: 0, destHost: 'x', destPort: 1 },
        ],
      }),
    });
    const { connectionId } = await h.invoke('ssh:connect', {
      target: { profileId: 't' },
      cols: 80,
      rows: 24,
      shell: false,
    });
    const hostKey = await h.waitFor('ssh:prompt', (p) => p.connectionId === connectionId);
    expect(hostKey.prompt.kind).toBe('host-key-unknown');
    await h.invoke('ssh:answer', {
      connectionId,
      promptId: hostKey.promptId,
      answer: { kind: 'host-key', accept: true },
    });
    const password = await h.waitFor(
      'ssh:prompt',
      (p) => p.connectionId === connectionId && p.prompt.kind === 'password',
    );
    await h.invoke('ssh:answer', {
      connectionId,
      promptId: password.promptId,
      answer: { kind: 'secret', value: 'pw', save: true },
    });
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'ready');
    await h.waitFor('ssh:profilesChanged');
    expect(h.secrets.values.get('ssh:t:password')).toBe('pw');

    const connect = h.posted.find((r) => r.type === 'connect');
    expect(connect).toMatchObject({ plan: { shell: false, forwards: [] } });
    expect(target.shellChannels()).toBe(0);

    await h.invoke('ssh:write', { connectionId, data: 'ls\n' });
    await h.invoke('ssh:resize', { connectionId, cols: 100, rows: 40 });
    expect(h.posted.filter((r) => r.type === 'write' || r.type === 'resize')).toEqual([]);
    expect(h.events.filter((e) => e.channel === 'ssh:data')).toEqual([]);
    expect(await h.invoke('ssh:forward:list', { connectionId })).toEqual([]);

    const attached = await h.invoke('ssh:attach', { connectionId }, 2);
    expect(attached).toEqual({ scrollback: '', state: 'ready', pendingPrompt: null });
    expect(await h.invoke('sftp:realpath', { connectionId, path: '.' })).toEqual({ path: '/' });
    await h.invoke('ssh:disconnect', { connectionId }, 2);
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'closed');
  });

  it('signs in with a PKCS#8 key file named in a quick connect target', async () => {
    const key = pkcs8KeyFile(emptyFolder());
    const target = await server({
      users: { alice: { publicKey: key.publicKey } },
      sftpRoot: emptyFolder(),
    });
    const h = harness();
    trust(h, target);
    const { connectionId } = await h.invoke('ssh:connect', {
      target: { host: '127.0.0.1', port: target.port, username: 'alice', identityFile: key.path },
      cols: 80,
      rows: 24,
      shell: false,
    });
    await h.waitFor('ssh:status', (s) => s.connectionId === connectionId && s.state === 'ready');
    expect(target.authAttempts).toEqual(['none', 'publickey', 'publickey']);
    expect(h.events.filter((e) => e.channel === 'ssh:prompt')).toEqual([]);
    expect(await h.invoke('sftp:realpath', { connectionId, path: '.' })).toEqual({ path: '/' });
  });

  it('returns the picked key file path without granting the page access to it', async () => {
    const h = harness({ keyFile: '/keys/server.pem' });
    expect(await h.invoke('ssh:pickKeyFile', {})).toEqual({ path: '/keys/server.pem' });
    expect(h.granted).toEqual([]);
    const cancelled = harness();
    expect(await cancelled.invoke('ssh:pickKeyFile', {})).toEqual({ path: null });
  });

  it('provides remoteHost: transfer messages both ways, labels, closed connections, targets and crashes', async () => {
    const target = await server({ users: { alice: { password: 'pw' } }, sftpRoot: emptyFolder() });
    const received: unknown[] = [];
    let context: RemoteHostExtensionContext | null = null;
    const closedInHost: string[] = [];
    const h = harness({
      extension: (ctx) => {
        context = ctx;
        return {
          handle: (message) => {
            received.push(message);
            ctx.emit({ echo: message });
          },
          connectionClosed: (id) => closedInHost.push(id),
          shutdown: async () => undefined,
        };
      },
    });
    trust(h, target);
    await h.invoke('ssh:profiles:save', {
      profile: profile('t', target.port, 'alice'),
      password: 'pw',
    });
    const remote = h.provided.remoteHost;
    if (!remote) throw new Error('remoteHost was not provided');

    const events: unknown[] = [];
    const offEvents = remote.onTransferEvent((event) => events.push(event));
    remote.postTransfer({ op: 'hello' });
    expect(received).toEqual([{ op: 'hello' }]);
    await vi.waitFor(() => expect(events).toEqual([{ echo: { op: 'hello' } }]));
    offEvents();

    const closed: string[] = [];
    remote.onSshConnectionClosed((id) => closed.push(id));
    const connectionId = await connectReady(h, 't');
    expect(remote.sshConnectionLabel(connectionId)).toBe(`alice@127.0.0.1:${target.port}`);
    expect(remote.sshConnectionLabel('missing')).toBeNull();
    const fs = await (context as RemoteHostExtensionContext | null)?.openSftp(connectionId);
    expect(await fs?.realpath('.')).toBe('/');

    await h.invoke('ssh:disconnect', { connectionId });
    await vi.waitFor(() => expect(closed).toEqual([connectionId]));
    expect(closedInHost).toEqual([connectionId]);
    expect(remote.sshConnectionLabel(connectionId)).toBeNull();

    const crashes: number[] = [];
    remote.onCrash(() => crashes.push(1));
    const second = await connectReady(h, 't');
    // The new connection reaches the same server with the same host key.
    expect(remote.sameSshTarget(connectionId, second, 1)).toBe(true);
    expect(remote.sameSshTarget(connectionId, second, 2)).toBe(false);
    expect(remote.sameSshTarget(second, connectionId, 1)).toBe(false);
    h.crash();
    expect(crashes).toEqual([1]);
    expect(closed).toEqual([connectionId, second]);
  });

  it('provides sshProfiles: adds profiles with secrets, or without them when the vault is locked', async () => {
    const h = harness();
    const writer = h.provided.sshProfiles;
    if (!writer) throw new Error('sshProfiles was not provided');
    const result = await writer.add(profile('p1', 22, 'alice'), {
      password: 'secret-1',
      passphrase: 'secret-2',
    });
    expect(result).toEqual({ secretsSaved: 2 });
    expect(h.secrets.values.get('ssh:p1:password')).toBe('secret-1');
    expect(h.secrets.values.get('ssh:p1:passphrase')).toBe('secret-2');
    await h.waitFor('ssh:profilesChanged');
    expect(await writer.list()).toMatchObject([
      { id: 'p1', hasPassword: true, hasPassphrase: true },
    ]);
    await expect(writer.add(profile('p1', 22, 'bob'), {})).rejects.toThrow(/already exists/);

    h.secrets.unlocked = false;
    expect(await writer.add(profile('p2', 22, 'bob'), { password: 'secret-3' })).toEqual({
      secretsSaved: 0,
    });
    expect(h.secrets.values.has('ssh:p2:password')).toBe(false);
    expect((await writer.list()).find((p) => p.id === 'p2')).toMatchObject({
      hasPassword: false,
    });
    expect(readFileSync(join(h.userData, 'ssh-profiles.json'), 'utf8')).not.toContain('secret-');
  });
});
