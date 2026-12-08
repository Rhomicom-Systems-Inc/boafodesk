import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FtpSecurity } from '@boafodesk/contracts';
import { peerCertificateSchema, type PeerCertificate } from '../protocol';
import { createTestCertificate } from '../test-support/certificate';
import { removeTree, startTestFtpServer, type TestFtpServer } from '../test-support/ftp-server';
import { FtpFs, FtpOpenError, parseMlst, type FtpSessionOptions } from './ftp-fs';

async function* chunks(...parts: string[]): AsyncIterable<Uint8Array> {
  for (const part of parts) yield Buffer.from(part);
}

async function readAll(iterable: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of iterable) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts).toString();
}

let root: string;
let server: TestFtpServer | null = null;
const sessions: FtpFs[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kd-ftpfs-'));
});

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
  await server?.close();
  server = null;
  await removeTree(root);
});

async function start(security: FtpSecurity, mlst = true): Promise<TestFtpServer> {
  server = await startTestFtpServer({ root, security, mlst });
  return server;
}

function options(s: TestFtpServer, extra: Partial<FtpSessionOptions> = {}): FtpSessionOptions {
  return {
    host: s.host,
    port: s.port,
    security: 'none',
    username: 'alice',
    password: 'secret',
    timeoutMs: 5000,
    checkCertificate: async () => true,
    ...extra,
  };
}

async function open(opts: FtpSessionOptions): Promise<FtpFs> {
  const fs = await FtpFs.open(opts);
  sessions.push(fs);
  return fs;
}

describe('FtpFs', () => {
  for (const security of ['none', 'explicit', 'implicit'] as const) {
    for (const mlst of [true, false]) {
      it(`does every file operation (${security}, MLST ${mlst ? 'on' : 'off'})`, async () => {
        const s = await start(security, mlst);
        const seen: PeerCertificate[] = [];
        const fs = await open(
          options(s, {
            security,
            checkCertificate: async (certificate) => {
              seen.push(certificate);
              return true;
            },
          }),
        );
        if (security === 'none') {
          expect(seen).toEqual([]);
          expect(fs.fingerprint).toBeNull();
        } else {
          expect(seen).toHaveLength(1);
          expect(peerCertificateSchema.parse(seen[0])).toMatchObject({
            fingerprint: s.certificate?.fingerprint,
            subject: 'CN=localhost',
            authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT',
            hostnameError: null,
          });
          expect(s.commands).toContain('PROT P');
        }
        expect(await fs.realpath('.')).toBe('/');
        await fs.mkdir('/docs');
        await fs.write('/docs/a.txt', chunks('hello ', 'world'), 0, new AbortController().signal);
        expect(await readFile(join(root, 'docs', 'a.txt'), 'utf8')).toBe('hello world');
        expect(await fs.realpath('/docs')).toBe('/docs');

        const entry = await fs.stat('/docs/a.txt');
        expect(entry).toMatchObject({ name: 'a.txt', type: 'file', size: 11 });
        expect(entry?.mtimeMs).toBeGreaterThan(0);
        expect(await fs.stat('/docs')).toMatchObject({ type: 'directory' });
        expect(await fs.stat('/missing')).toBeNull();

        const list = await fs.list('/docs');
        expect(list.map((e) => [e.name, e.type, e.size])).toEqual([['a.txt', 'file', 11]]);

        expect(await readAll(fs.read('/docs/a.txt', 6, new AbortController().signal))).toBe(
          'world',
        );
        // Offset equal to the size appends, a smaller one replaces the tail.
        await fs.write('/docs/a.txt', chunks('!'), 11, new AbortController().signal);
        expect(await readFile(join(root, 'docs', 'a.txt'), 'utf8')).toBe('hello world!');
        await fs.write('/docs/a.txt', chunks('there'), 6, new AbortController().signal);
        expect(await readFile(join(root, 'docs', 'a.txt'), 'utf8')).toBe('hello there');
        await expect(
          fs.write('/docs/a.txt', chunks('x'), 100, new AbortController().signal),
        ).rejects.toThrow(/shorter/);

        await fs.rename('/docs/a.txt', '/docs/b.txt');
        expect((await fs.list('/docs')).map((e) => e.name)).toEqual(['b.txt']);
        await fs.removeFile('/docs/b.txt');
        await fs.removeDir('/docs');
        expect(await fs.list('/')).toEqual([]);
        expect(fs.closed).toBe(false);
        await fs.close();
        expect(fs.closed).toBe(true);
      });
    }
  }

  it('sends nothing before the certificate is accepted', async () => {
    const s = await start('explicit');
    let accept: (value: boolean) => void = () => undefined;
    const opening = open(
      options(s, {
        security: 'explicit',
        checkCertificate: () => new Promise<boolean>((resolve) => (accept = resolve)),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(s.commands).toEqual(['AUTH TLS']);
    accept(true);
    await opening;
    expect(s.commands).toContain('USER alice');
  });

  it('gives up without sending USER when the certificate is refused', async () => {
    const s = await start('implicit');
    const error = await FtpFs.open(
      options(s, { security: 'implicit', checkCertificate: async () => false }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FtpOpenError);
    expect((error as FtpOpenError).reason).toBe('certificate');
    expect(s.commands).toEqual([]);
  });

  it('reports a host name that does not match the certificate', async () => {
    server = await startTestFtpServer({
      root,
      security: 'explicit',
      certificate: createTestCertificate({ names: ['ftp.example.invalid'] }),
    });
    let seen: PeerCertificate | null = null;
    await open(
      options(server, {
        security: 'explicit',
        checkCertificate: async (certificate) => {
          seen = certificate;
          return true;
        },
      }),
    );
    expect(seen).toMatchObject({ hostnameError: expect.stringContaining('127.0.0.1') });
  });

  it('fails a session that presents another certificate than the accepted one', async () => {
    const s = await start('explicit');
    const accepted = s.certificate?.fingerprint;
    const other = createTestCertificate().fingerprint;
    await open(
      options(s, {
        security: 'explicit',
        checkCertificate: async (c) => c.fingerprint === accepted,
      }),
    );
    const error = await FtpFs.open(
      options(s, { security: 'explicit', checkCertificate: async (c) => c.fingerprint === other }),
    ).catch((e: unknown) => e);
    expect((error as FtpOpenError).reason).toBe('certificate');
  });

  it('reports refused logins as auth failures', async () => {
    const s = await start('none');
    const error = await FtpFs.open(options(s, { password: 'wrong' })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FtpOpenError);
    expect((error as FtpOpenError).reason).toBe('auth');
    expect(String((error as Error).message)).not.toContain('wrong');
  });

  it('reports an unreachable server as a network failure', async () => {
    const s = await start('none');
    const port = s.port;
    await s.close();
    server = null;
    const error = await FtpFs.open({
      ...options({ host: '127.0.0.1', port } as TestFtpServer),
    }).catch((e: unknown) => e);
    expect((error as FtpOpenError).reason).toBe('network');
  });

  for (const security of ['none', 'explicit'] as const) {
    it(`stops a download and an upload promptly when aborted (${security})`, async () => {
      const s = await start(security);
      await mkdir(join(root, 'big'));
      await writeFile(join(root, 'big', 'file.bin'), Buffer.alloc(20 * 1024 * 1024, 7));
      const fs = await open(options(s, { security }));
      const controller = new AbortController();
      let received = 0;
      const started = Date.now();
      const reading = (async () => {
        for await (const chunk of fs.read('/big/file.bin', 0, controller.signal)) {
          received += chunk.length;
          if (received > 1024 * 1024) controller.abort();
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      })();
      await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
      expect(Date.now() - started).toBeLessThan(3000);
      expect(fs.closed).toBe(true);

      const fs2 = await open(options(s, { security }));
      const upload = new AbortController();
      async function* endless(): AsyncIterable<Uint8Array> {
        for (let i = 0; ; i += 1) {
          if (i === 20) upload.abort();
          yield Buffer.alloc(64 * 1024, 1);
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      }
      await expect(fs2.write('/big/up.bin', endless(), 0, upload.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(fs2.closed).toBe(true);
    });
  }

  it('is closed after the server drops the connection', async () => {
    const s = await start('none');
    const fs = await open(options(s));
    s.dropAll();
    await expect(fs.list('/')).rejects.toThrow();
    expect(fs.closed).toBe(true);
  });
});

describe('parseMlst', () => {
  it('reads the facts of an MLST reply', () => {
    const message =
      '250-Listing /a\r\n type=file;size=12;modify=20240102030405.5;unix.mode=0640; /a\r\n250 End';
    expect(parseMlst(message, '/a')).toEqual({
      name: 'a',
      type: 'file',
      size: 12,
      mtimeMs: Date.UTC(2024, 0, 2, 3, 4, 5, 500),
      mode: 0o640,
    });
    expect(parseMlst('250 End', '/a')).toBeNull();
  });
});
