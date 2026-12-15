import * as fs from 'node:fs';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { join, posix } from 'node:path';
import { Server, utils, type Attributes, type SFTPWrapper } from 'ssh2';

/**
 * An in-process SSH server for tests: password, keyboard-interactive and
 * public key auth, a shell that echoes input, direct-tcpip forwarding and a minimal SFTP
 * subsystem backed by a local folder.
 */

export interface TestHostKey {
  /** OpenSSH private key text, for the server. */
  readonly privateKey: string;
  readonly keyType: string;
  /** The public key blob, as a known_hosts line carries it in base64. */
  readonly blob: Buffer;
}

export function generateHostKey(): TestHostKey {
  let pair = utils.generateKeyPairSync('ed25519');
  // ssh2 drops a leading zero byte of the public key when it writes one, so
  // about one key in 200 cannot be read back. Generate another one then.
  for (let tries = 0; utils.parseKey(pair.private) instanceof Error; tries++) {
    if (tries === 10) throw new Error('Could not generate a usable host key');
    pair = utils.generateKeyPairSync('ed25519');
  }
  const [keyType, base64] = pair.public.split(' ');
  if (!keyType || !base64) throw new Error('Unexpected public key format');
  return { privateKey: pair.private, keyType, blob: Buffer.from(base64, 'base64') };
}

/** A known_hosts line for a key of a server on 127.0.0.1 at `port`. */
export function knownHostsLine(port: number, key: TestHostKey): string {
  return `[127.0.0.1]:${port} ${key.keyType} ${key.blob.toString('base64')}\n`;
}

export interface TestUser {
  readonly password?: string;
  /** Answers expected for one keyboard-interactive round, one per question. */
  readonly keyboard?: readonly string[];
  /** Public key the user may sign in with, as an authorized_keys line. */
  readonly publicKey?: string;
}

export interface TestServerOptions {
  readonly hostKey?: TestHostKey;
  readonly users: Readonly<Record<string, TestUser>>;
  /** Folder that SFTP's "/" maps to. No SFTP without it. */
  readonly sftpRoot?: string;
  /** What the shell prints when it opens. Defaults to "welcome" and a line break. */
  readonly shellGreeting?: string;
}

export interface TestServer {
  readonly port: number;
  /** SFTP channels opened so far, across all clients. */
  readonly sftpChannels: () => number;
  /** Clients that connected so far. */
  readonly connections: () => number;
  /** Shell channels opened so far, across all clients. */
  readonly shellChannels: () => number;
  readonly hostKey: TestHostKey;
  /** Every authentication method a client tried, in order. */
  readonly authAttempts: string[];
  close(): Promise<void>;
}

const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

function attrsOf(stats: fs.Stats): Attributes {
  let type = 0;
  if (stats.isDirectory()) type = S_IFDIR;
  else if (stats.isSymbolicLink()) type = S_IFLNK;
  else if (stats.isFile()) type = S_IFREG;
  return {
    mode: type | (stats.mode & 0o7777),
    uid: 0,
    gid: 0,
    size: stats.size,
    atime: Math.floor(stats.atimeMs / 1000),
    mtime: Math.floor(stats.mtimeMs / 1000),
  };
}

const { STATUS_CODE, OPEN_MODE } = utils.sftp;

function statusFor(error: unknown): number {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return STATUS_CODE.NO_SUCH_FILE;
  if (code === 'EACCES' || code === 'EPERM') return STATUS_CODE.PERMISSION_DENIED;
  return STATUS_CODE.FAILURE;
}

/** Serves SFTP requests from a folder. Only what the client in this package uses. */
function serveSftp(sftp: SFTPWrapper, root: string): void {
  const local = (remote: string): string => join(root, posix.normalize(`/${remote}`));
  const files = new Map<string, number>();
  const dirs = new Map<string, { path: string; done: boolean }>();
  let next = 0;
  const newHandle = (): Buffer => {
    const handle = Buffer.alloc(4);
    handle.writeUInt32BE(next++);
    return handle;
  };

  const guard = (reqId: number, work: () => void): void => {
    try {
      work();
    } catch (error) {
      sftp.status(reqId, statusFor(error));
    }
  };

  sftp.on('OPEN', (reqId, filename, flags, attrs) =>
    guard(reqId, () => {
      let mode = 'r';
      if (flags & OPEN_MODE.WRITE) {
        mode = flags & OPEN_MODE.APPEND ? 'a' : flags & OPEN_MODE.TRUNC ? 'w' : 'r+';
        if (flags & OPEN_MODE.CREAT && !fs.existsSync(local(filename))) mode = 'w';
        if (flags & OPEN_MODE.READ) mode += '+';
        mode = mode.replace('++', '+');
      }
      const fd = fs.openSync(local(filename), mode, attrs.mode ?? 0o644);
      const handle = newHandle();
      files.set(handle.toString('hex'), fd);
      sftp.handle(reqId, handle);
    }),
  );
  sftp.on('READ', (reqId, handle, offset, length) =>
    guard(reqId, () => {
      const fd = files.get(handle.toString('hex'));
      if (fd === undefined) return sftp.status(reqId, STATUS_CODE.FAILURE);
      const buffer = Buffer.alloc(length);
      const read = fs.readSync(fd, buffer, 0, length, offset);
      if (read === 0) return sftp.status(reqId, STATUS_CODE.EOF);
      sftp.data(reqId, buffer.subarray(0, read));
    }),
  );
  sftp.on('WRITE', (reqId, handle, offset, data) =>
    guard(reqId, () => {
      const fd = files.get(handle.toString('hex'));
      if (fd === undefined) return sftp.status(reqId, STATUS_CODE.FAILURE);
      fs.writeSync(fd, data, 0, data.length, offset);
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('FSTAT', (reqId, handle) =>
    guard(reqId, () => {
      const fd = files.get(handle.toString('hex'));
      if (fd === undefined) return sftp.status(reqId, STATUS_CODE.FAILURE);
      sftp.attrs(reqId, attrsOf(fs.fstatSync(fd)));
    }),
  );
  // Only the size is applied: resumed uploads cut the file to the resume offset.
  sftp.on('FSETSTAT', (reqId, handle, attrs) =>
    guard(reqId, () => {
      const fd = files.get(handle.toString('hex'));
      if (fd === undefined) return sftp.status(reqId, STATUS_CODE.FAILURE);
      if (attrs.size !== undefined) fs.ftruncateSync(fd, attrs.size);
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('SETSTAT', (reqId, path, attrs) =>
    guard(reqId, () => {
      if (attrs.size !== undefined) fs.truncateSync(local(path), attrs.size);
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('CLOSE', (reqId, handle) =>
    guard(reqId, () => {
      const key = handle.toString('hex');
      const fd = files.get(key);
      if (fd !== undefined) {
        fs.closeSync(fd);
        files.delete(key);
      } else if (!dirs.delete(key)) {
        return sftp.status(reqId, STATUS_CODE.FAILURE);
      }
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('OPENDIR', (reqId, path) =>
    guard(reqId, () => {
      if (!fs.statSync(local(path)).isDirectory()) return sftp.status(reqId, STATUS_CODE.FAILURE);
      const handle = newHandle();
      dirs.set(handle.toString('hex'), { path, done: false });
      sftp.handle(reqId, handle);
    }),
  );
  sftp.on('READDIR', (reqId, handle) =>
    guard(reqId, () => {
      const dir = dirs.get(handle.toString('hex'));
      if (!dir) return sftp.status(reqId, STATUS_CODE.FAILURE);
      if (dir.done) return sftp.status(reqId, STATUS_CODE.EOF);
      dir.done = true;
      const names = fs.readdirSync(local(dir.path)).map((name) => {
        const stats = fs.lstatSync(join(local(dir.path), name));
        return { filename: name, longname: name, attrs: attrsOf(stats) };
      });
      sftp.name(reqId, names);
    }),
  );
  sftp.on('LSTAT', (reqId, path) =>
    guard(reqId, () => sftp.attrs(reqId, attrsOf(fs.lstatSync(local(path))))),
  );
  sftp.on('STAT', (reqId, path) =>
    guard(reqId, () => sftp.attrs(reqId, attrsOf(fs.statSync(local(path))))),
  );
  sftp.on('REALPATH', (reqId, path) =>
    guard(reqId, () => {
      const resolved = posix.normalize(`/${path === '.' ? '' : path}`);
      sftp.name(reqId, [{ filename: resolved, longname: resolved, attrs: {} as Attributes }]);
    }),
  );
  sftp.on('MKDIR', (reqId, path) =>
    guard(reqId, () => {
      fs.mkdirSync(local(path));
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('RMDIR', (reqId, path) =>
    guard(reqId, () => {
      fs.rmdirSync(local(path));
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('REMOVE', (reqId, path) =>
    guard(reqId, () => {
      fs.unlinkSync(local(path));
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  sftp.on('RENAME', (reqId, from, to) =>
    guard(reqId, () => {
      fs.renameSync(local(from), local(to));
      sftp.status(reqId, STATUS_CODE.OK);
    }),
  );
  // A channel cut off mid-transfer leaves its files open: close them.
  sftp.on('close', () => {
    for (const fd of files.values()) fs.closeSync(fd);
    files.clear();
    dirs.clear();
  });
}

export async function startTestServer(options: TestServerOptions): Promise<TestServer> {
  const hostKey = options.hostKey ?? generateHostKey();
  const authAttempts: string[] = [];
  const clients = new Set<{ end(): void }>();
  let sftpChannels = 0;
  let shellChannels = 0;
  let connections = 0;
  const server = new Server({ hostKeys: [hostKey.privateKey] }, (client) => {
    clients.add(client);
    connections += 1;
    // Without this, each small SFTP reply can wait about 40 ms for a delayed ACK on Linux.
    // ssh2 has setNoDelay on server connections, but its type definitions leave it out.
    (client as typeof client & { setNoDelay(noDelay: boolean): void }).setNoDelay(true);
    client.on('close', () => clients.delete(client));
    client.on('error', () => {
      // A client that disconnects abruptly is normal in these tests.
    });
    client.on('authentication', (ctx) => {
      authAttempts.push(ctx.method);
      const user = options.users[ctx.username];
      const methods: ('password' | 'keyboard-interactive' | 'publickey')[] = [];
      if (user?.password !== undefined) methods.push('password');
      if (user?.keyboard !== undefined) methods.push('keyboard-interactive');
      if (user?.publicKey !== undefined) methods.push('publickey');
      if (ctx.method === 'publickey' && user?.publicKey !== undefined) {
        const allowed = utils.parseKey(user.publicKey);
        if (allowed instanceof Error || Array.isArray(allowed)) return ctx.reject(methods);
        if (ctx.key.algo !== allowed.type || !ctx.key.data.equals(allowed.getPublicSSH())) {
          return ctx.reject(methods);
        }
        // Without a signature the client only asks whether the key would do.
        if (!ctx.signature || !ctx.blob) return ctx.accept();
        return allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo)
          ? ctx.accept()
          : ctx.reject(methods);
      }
      if (ctx.method === 'password' && user?.password !== undefined) {
        return ctx.password === user.password ? ctx.accept() : ctx.reject(methods);
      }
      if (ctx.method === 'keyboard-interactive' && user?.keyboard !== undefined) {
        const expected = user.keyboard;
        const prompts = expected.map((_, i) => ({ prompt: `Code ${i + 1}: `, echo: false }));
        ctx.prompt(prompts, 'Verification', 'Enter the codes', (answers) => {
          const ok =
            answers.length === expected.length && answers.every((a, i) => a === expected[i]);
          if (ok) ctx.accept();
          else ctx.reject(methods);
        });
        return;
      }
      ctx.reject(methods);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty?.());
        session.on('window-change', (acceptChange) => acceptChange?.());
        session.on('shell', (acceptShell) => {
          shellChannels += 1;
          const stream = acceptShell();
          stream.write(options.shellGreeting ?? 'welcome\r\n');
          stream.on('data', (data: Buffer) => stream.write(`out:${data.toString()}`));
        });
        session.on('sftp', (acceptSftp, rejectSftp) => {
          if (!options.sftpRoot) return rejectSftp();
          sftpChannels += 1;
          serveSftp(acceptSftp(), options.sftpRoot);
        });
      });
      client.on('tcpip', (accept, reject, info) => {
        const socket = netConnect(info.destPort, info.destIP);
        socket.once('connect', () => {
          const channel = accept();
          channel.pipe(socket).pipe(channel);
          channel.on('error', () => socket.destroy());
        });
        socket.once('error', () => reject());
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    hostKey,
    authAttempts,
    sftpChannels: () => sftpChannels,
    connections: () => connections,
    shellChannels: () => shellChannels,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const client of clients) client.end();
      }),
  };
}
