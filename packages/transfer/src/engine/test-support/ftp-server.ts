import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, rmdir, stat, truncate, unlink } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { join, posix, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import {
  createSecureContext,
  createServer as createTlsServer,
  TLSSocket,
  type SecureContext,
} from 'node:tls';
import { createTestCertificate, type TestCertificate } from './certificate';

/**
 * A small FTP server for tests. It serves a local folder, supports passive
 * mode only, and speaks enough of RFC 959, 2228, 2428 and 3659 for the
 * engine: login, listings (LIST, MLSD, MLST), SIZE, MDTM, REST, RETR, STOR,
 * APPE, folders, renames, and TLS (AUTH TLS, PBSZ, PROT P, implicit TLS).
 */

export interface TestFtpServerOptions {
  /** Folder served as "/". */
  root: string;
  user?: string;
  password?: string;
  security?: 'none' | 'explicit' | 'implicit';
  /** Certificate for TLS. A fresh self-signed one when absent. */
  certificate?: TestCertificate;
  /** Offer MLST and MLSD in FEAT and accept them. Default true. */
  mlst?: boolean;
  /**
   * Maps the port of a passive data listener to the port announced to the
   * client, so data connections can run through a proxy.
   */
  announcePort?: (port: number) => number | Promise<number>;
}

export interface TestFtpServer {
  readonly host: string;
  readonly port: number;
  readonly certificate: TestCertificate | null;
  /** Commands received, in order, with PASS arguments hidden. */
  readonly commands: string[];
  /** Number of control connections accepted so far. */
  readonly connectionCount: number;
  /** Local path of a server path. */
  diskPath(remotePath: string): string;
  /** SHA-256 of a served file, computed by the server from its disk. */
  hash(remotePath: string): Promise<string>;
  /** Destroys every control and data connection. */
  dropAll(): void;
  close(): Promise<void>;
}

interface Reply {
  code: number;
  text: string;
}

const READY = '220 Test FTP server ready';

function mlsxFacts(info: { isDirectory(): boolean; size: number; mtimeMs: number; mode: number }) {
  const modify = new Date(info.mtimeMs)
    .toISOString()
    .replace(/[-:T]/g, '')
    .replace(/\.\d+Z$/, '');
  const type = info.isDirectory() ? 'dir' : 'file';
  const mode = (info.mode & 0o777).toString(8).padStart(4, '0');
  return `type=${type};size=${info.size};modify=${modify};unix.mode=${mode};`;
}

function listLine(name: string, info: { isDirectory(): boolean; size: number; mtimeMs: number }) {
  const date = new Date(info.mtimeMs);
  const month = date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = String(date.getUTCDate()).padStart(2, ' ');
  const time = `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
  const kind = info.isDirectory() ? 'drwxr-xr-x' : '-rw-r--r--';
  return `${kind} 1 owner group ${info.size} ${month} ${day} ${time} ${name}`;
}

class Session {
  private socket: Socket;
  private buffer = '';
  private decoder = new StringDecoder('utf8');
  private queue: string[] = [];
  private busy = false;
  private user: string | null = null;
  private loggedIn = false;
  private cwd = '/';
  private rest = 0;
  private renameFrom: string | null = null;
  private protect = false;
  private passive: Promise<Socket> | null = null;
  private listener: Server | null = null;
  readonly sockets = new Set<Socket>();

  constructor(
    socket: Socket,
    private readonly server: FtpTestServer,
  ) {
    this.socket = socket;
    this.attach(socket);
    this.write({ code: 220, text: READY.slice(4) });
  }

  private attach(socket: Socket): void {
    this.socket = socket;
    this.sockets.add(socket);
    // No setEncoding here: a socket that is later wrapped for AUTH TLS must stay binary.
    this.decoder = new StringDecoder('utf8');
    socket.on('data', this.onData);
    socket.on('error', () => this.destroy());
    socket.on('close', () => this.destroy());
  }

  private onData = (chunk: Buffer): void => {
    this.buffer += this.decoder.write(chunk);
    let index: number;
    while ((index = this.buffer.indexOf('\r\n')) >= 0) {
      this.queue.push(this.buffer.slice(0, index));
      this.buffer = this.buffer.slice(index + 2);
    }
    void this.pump();
  };

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      let line: string | undefined;
      while ((line = this.queue.shift()) !== undefined) {
        await this.command(line);
      }
    } finally {
      this.busy = false;
    }
  }

  private write(reply: Reply | string): void {
    if (this.socket.destroyed) return;
    this.socket.write(typeof reply === 'string' ? reply : `${reply.code} ${reply.text}\r\n`);
  }

  destroy(): void {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.listener?.close();
    this.listener = null;
    this.server.sessions.delete(this);
  }

  private resolve(arg: string): string {
    return posix.resolve(this.cwd, arg || '.');
  }

  private async command(line: string): Promise<void> {
    const space = line.indexOf(' ');
    const verb = (space < 0 ? line : line.slice(0, space)).toUpperCase();
    const arg = space < 0 ? '' : line.slice(space + 1);
    this.server.commands.push(verb === 'PASS' ? 'PASS ***' : line);
    const open = new Set([
      'USER',
      'PASS',
      'AUTH',
      'PBSZ',
      'PROT',
      'FEAT',
      'SYST',
      'OPTS',
      'QUIT',
      'NOOP',
    ]);
    if (!this.loggedIn && !open.has(verb)) return this.write({ code: 530, text: 'Please log in' });
    try {
      await this.run(verb, arg);
    } catch (error) {
      this.write({ code: 550, text: (error as Error).message.replace(/[\r\n]/g, ' ') });
    }
  }

  private async run(verb: string, arg: string): Promise<void> {
    const server = this.server;
    switch (verb) {
      case 'USER':
        if (server.security === 'explicit' && !(this.socket instanceof TLSSocket)) {
          return this.write({ code: 530, text: 'TLS required' });
        }
        this.user = arg;
        return this.write({ code: 331, text: 'Password required' });
      case 'PASS':
        if (this.user === server.user && arg === server.password) {
          this.loggedIn = true;
          return this.write({ code: 230, text: 'Logged in' });
        }
        return this.write({ code: 530, text: 'Login incorrect' });
      case 'AUTH':
        if (server.security !== 'explicit' || arg.toUpperCase() !== 'TLS' || !server.context) {
          return this.write({ code: 504, text: 'Not supported' });
        }
        this.write({ code: 234, text: 'Starting TLS' });
        return this.upgrade(server.context);
      case 'PBSZ':
        return this.write({ code: 200, text: 'PBSZ=0' });
      case 'PROT':
        if (arg.toUpperCase() === 'P' && server.context) {
          this.protect = true;
          return this.write({ code: 200, text: 'Protection set to private' });
        }
        if (arg.toUpperCase() === 'C') {
          this.protect = false;
          return this.write({ code: 200, text: 'Protection set to clear' });
        }
        return this.write({ code: 536, text: 'Not supported' });
      case 'SYST':
        return this.write({ code: 215, text: 'UNIX Type: L8' });
      case 'FEAT': {
        const features = ['SIZE', 'MDTM', 'REST STREAM', 'EPSV', 'PASV', 'UTF8'];
        if (server.mlst) features.unshift('MLST type*;size*;modify*;unix.mode*;');
        if (server.context) features.push('AUTH TLS', 'PBSZ', 'PROT');
        return this.write(
          `211-Features:\r\n${features.map((f) => ` ${f}\r\n`).join('')}211 End\r\n`,
        );
      }
      case 'OPTS':
        return this.write({ code: 200, text: 'OK' });
      case 'NOOP':
        return this.write({ code: 200, text: 'OK' });
      case 'QUIT':
        this.write({ code: 221, text: 'Bye' });
        this.socket.end();
        return;
      case 'TYPE':
      case 'STRU':
        return this.write({ code: 200, text: 'OK' });
      case 'PWD':
        return this.write({ code: 257, text: `"${this.cwd}" is the current folder` });
      case 'CWD': {
        const target = this.resolve(arg);
        const info = await stat(server.diskPath(target));
        if (!info.isDirectory()) throw new Error('Not a folder');
        this.cwd = target;
        return this.write({ code: 250, text: 'OK' });
      }
      case 'CDUP':
        this.cwd = posix.dirname(this.cwd);
        return this.write({ code: 250, text: 'OK' });
      case 'PASV':
      case 'EPSV': {
        const port = await this.openPassive();
        if (verb === 'EPSV') {
          return this.write({ code: 229, text: `Entering Extended Passive Mode (|||${port}|)` });
        }
        return this.write({
          code: 227,
          text: `Entering Passive Mode (127,0,0,1,${port >> 8},${port & 255})`,
        });
      }
      case 'LIST':
      case 'MLSD': {
        if (verb === 'MLSD' && !server.mlst) return this.write({ code: 500, text: 'Unknown' });
        // Skip LIST options such as "-a".
        const target = arg.replace(/^(-\S+\s*)+/, '');
        const path = this.resolve(target);
        const dir = server.diskPath(path);
        const names = await readdir(dir);
        const lines: string[] = [];
        for (const name of names) {
          const info = await stat(join(dir, name)).catch(() => null);
          if (!info) continue;
          lines.push(verb === 'MLSD' ? `${mlsxFacts(info)} ${name}` : listLine(name, info));
        }
        const data = await this.data();
        this.write({ code: 150, text: 'Here comes the listing' });
        await new Promise<void>((resolve) =>
          data.end(lines.map((l) => `${l}\r\n`).join(''), resolve),
        );
        return this.write({ code: 226, text: 'Done' });
      }
      case 'MLST': {
        if (!server.mlst) return this.write({ code: 500, text: 'Unknown' });
        const path = this.resolve(arg);
        const info = await stat(server.diskPath(path));
        return this.write(`250-Listing ${path}\r\n ${mlsxFacts(info)} ${path}\r\n250 End\r\n`);
      }
      case 'SIZE': {
        const info = await stat(server.diskPath(this.resolve(arg)));
        if (!info.isFile()) throw new Error('Not a file');
        return this.write({ code: 213, text: String(info.size) });
      }
      case 'MDTM': {
        const info = await stat(server.diskPath(this.resolve(arg)));
        const text = new Date(info.mtimeMs)
          .toISOString()
          .replace(/[-:T]/g, '')
          .replace(/\.\d+Z$/, '');
        return this.write({ code: 213, text });
      }
      case 'REST':
        this.rest = Number.parseInt(arg, 10) || 0;
        return this.write({ code: 350, text: `Restarting at ${this.rest}` });
      case 'RETR': {
        const start = this.rest;
        this.rest = 0;
        const file = server.diskPath(this.resolve(arg));
        const info = await stat(file);
        if (!info.isFile()) throw new Error('Not a file');
        const data = await this.data();
        this.write({ code: 150, text: 'Sending' });
        try {
          await pipeline(createReadStream(file, { start }), data);
        } catch {
          return this.write({ code: 426, text: 'Transfer aborted' });
        }
        return this.write({ code: 226, text: 'Done' });
      }
      case 'STOR':
      case 'APPE': {
        const start = verb === 'STOR' ? this.rest : 0;
        this.rest = 0;
        const file = server.diskPath(this.resolve(arg));
        if (start > 0) {
          // Keep the first `start` bytes and replace the rest.
          const handle = await open(file, 'a');
          await handle.close();
          await truncate(file, start);
        }
        const data = await this.data();
        this.write({ code: 150, text: 'Receiving' });
        const target =
          verb === 'APPE'
            ? createWriteStream(file, { flags: 'a' })
            : createWriteStream(file, { flags: start > 0 ? 'r+' : 'w', start });
        try {
          await pipeline(data, target);
        } catch {
          return this.write({ code: 426, text: 'Transfer aborted' });
        }
        return this.write({ code: 226, text: 'Done' });
      }
      case 'DELE':
        await unlink(server.diskPath(this.resolve(arg)));
        return this.write({ code: 250, text: 'Deleted' });
      case 'MKD': {
        const path = this.resolve(arg);
        await mkdir(server.diskPath(path));
        return this.write({ code: 257, text: `"${path}" created` });
      }
      case 'RMD':
        await rmdir(server.diskPath(this.resolve(arg)));
        return this.write({ code: 250, text: 'Removed' });
      case 'RNFR':
        await stat(server.diskPath(this.resolve(arg)));
        this.renameFrom = this.resolve(arg);
        return this.write({ code: 350, text: 'Ready' });
      case 'RNTO': {
        const from = this.renameFrom;
        this.renameFrom = null;
        if (!from) return this.write({ code: 503, text: 'RNFR first' });
        await rename(server.diskPath(from), server.diskPath(this.resolve(arg)));
        return this.write({ code: 250, text: 'Renamed' });
      }
      default:
        return this.write({ code: 502, text: 'Not implemented' });
    }
  }

  private upgrade(context: SecureContext): Promise<void> {
    const raw = this.socket;
    raw.removeListener('data', this.onData);
    const secure = new TLSSocket(raw, { isServer: true, secureContext: context });
    return new Promise((resolve) => {
      secure.once('secure', () => resolve());
      secure.once('error', () => resolve());
      this.attach(secure);
    });
  }

  private async openPassive(): Promise<number> {
    this.listener?.close();
    const listener = createServer();
    this.listener = listener;
    this.passive = new Promise<Socket>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No data connection')), 10_000);
      listener.once('connection', (socket) => {
        clearTimeout(timer);
        listener.close();
        this.sockets.add(socket);
        socket.on('error', () => socket.destroy());
        if (!this.protect || !this.server.context) return resolve(socket);
        const secure = new TLSSocket(socket, {
          isServer: true,
          secureContext: this.server.context,
        });
        this.sockets.add(secure);
        secure.on('error', () => secure.destroy());
        secure.once('secure', () => resolve(secure));
      });
    });
    this.passive.catch(() => undefined);
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const port = (listener.address() as { port: number }).port;
    return this.server.announcePort ? await this.server.announcePort(port) : port;
  }

  private async data(): Promise<Socket> {
    const passive = this.passive;
    this.passive = null;
    if (!passive) throw new Error('Use PASV or EPSV first');
    return passive;
  }
}

class FtpTestServer implements TestFtpServer {
  readonly host = '127.0.0.1';
  port = 0;
  readonly commands: string[] = [];
  readonly sessions = new Set<Session>();
  connectionCount = 0;
  readonly certificate: TestCertificate | null;
  readonly context: SecureContext | null;
  readonly user: string;
  readonly password: string;
  readonly security: 'none' | 'explicit' | 'implicit';
  readonly mlst: boolean;
  readonly announcePort: TestFtpServerOptions['announcePort'];
  private readonly root: string;
  private listener: Server | null = null;

  constructor(options: TestFtpServerOptions) {
    this.root = options.root;
    this.user = options.user ?? 'alice';
    this.password = options.password ?? 'secret';
    this.security = options.security ?? 'none';
    this.mlst = options.mlst ?? true;
    this.announcePort = options.announcePort;
    this.certificate =
      this.security === 'none' ? null : (options.certificate ?? createTestCertificate());
    this.context = this.certificate
      ? createSecureContext({ key: this.certificate.key, cert: this.certificate.cert })
      : null;
  }

  async start(): Promise<void> {
    const onConnection = (socket: Socket): void => {
      this.connectionCount += 1;
      this.sessions.add(new Session(socket, this));
    };
    const listener =
      this.security === 'implicit' && this.certificate
        ? createTlsServer({ key: this.certificate.key, cert: this.certificate.cert }, onConnection)
        : createServer(onConnection);
    this.listener = listener;
    await new Promise<void>((resolve) => listener.listen(0, this.host, resolve));
    this.port = (listener.address() as { port: number }).port;
  }

  diskPath(remotePath: string): string {
    const clean = posix.resolve('/', remotePath);
    return clean === '/' ? this.root : join(this.root, ...clean.slice(1).split('/'));
  }

  async hash(remotePath: string): Promise<string> {
    const hash = createHash('sha256');
    await pipeline(createReadStream(this.diskPath(remotePath)), hash);
    return hash.digest('hex');
  }

  dropAll(): void {
    for (const session of [...this.sessions]) session.destroy();
  }

  async close(): Promise<void> {
    this.dropAll();
    const listener = this.listener;
    this.listener = null;
    if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
}

export async function startTestFtpServer(options: TestFtpServerOptions): Promise<TestFtpServer> {
  const server = new FtpTestServer(options);
  await server.start();
  return server;
}

/** Removes a folder tree made by a test. */
export async function removeTree(path: string): Promise<void> {
  if (!path || path === sep) throw new Error('Refusing to remove the file system root');
  await rm(path, { recursive: true, force: true });
}
