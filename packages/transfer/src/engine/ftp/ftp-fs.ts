import { posix } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { TLSSocket } from 'node:tls';
import {
  Client,
  FileType,
  FTPError,
  type FileInfo,
  type FTPContext,
  type FTPResponse,
} from 'basic-ftp';
import type { FtpSecurity, RemoteEntry, RemoteFs } from '@boafodesk/contracts';
import type { PeerCertificate } from '../protocol';
import { abortError } from '../abort';
import { describePeerCertificate } from './certificate';

/** Why an FTP session could not be opened. */
export type FtpOpenFailure = 'auth' | 'certificate' | 'network';

export class FtpOpenError extends Error {
  constructor(
    message: string,
    readonly reason: FtpOpenFailure,
  ) {
    super(message);
    this.name = 'FtpOpenError';
  }
}

export interface FtpSessionOptions {
  host: string;
  port: number;
  security: FtpSecurity;
  username: string;
  password: string;
  /** Control connection timeout. Default 30 s. */
  timeoutMs?: number;
  /**
   * Called after the TLS handshake and before anything else is sent. Resolve
   * true to log in, false to give up. Required for TLS.
   */
  checkCertificate?: (certificate: PeerCertificate) => Promise<boolean>;
  /** Called once the certificate is accepted (or right away without TLS), before USER is sent. */
  onAuthenticating?: () => void;
}

type TransferStrategy = (ftp: FTPContext) => Promise<FTPResponse>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The FTP reply code of an error, or null if it was not an FTP reply. */
function replyCode(error: unknown): number | null {
  return error instanceof FTPError ? error.code : null;
}

function parseMlsxTime(value: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!match) return 0;
  const [, y, mo, d, h, mi, s, ms] = match;
  return Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    Number((ms ?? '0').padEnd(3, '0')),
  );
}

function modeOf(info: FileInfo): number {
  const p = info.permissions;
  return p ? (p.user << 6) | (p.group << 3) | p.world : 0;
}

function toEntry(info: FileInfo): RemoteEntry {
  const type: RemoteEntry['type'] =
    info.type === FileType.Directory
      ? 'directory'
      : info.type === FileType.File
        ? 'file'
        : info.type === FileType.SymbolicLink
          ? 'symlink'
          : 'other';
  return {
    name: info.name,
    type,
    size: Math.max(0, info.size || 0),
    mtimeMs: info.modifiedAt ? info.modifiedAt.getTime() : 0,
    mode: modeOf(info),
  };
}

/**
 * Parses the fact line of an MLST reply ("250-...", " type=file;size=1; /path", "250 End").
 * Returns null if there is no usable fact line.
 */
export function parseMlst(message: string, path: string): RemoteEntry | null {
  const line = message.split(/\r?\n/).find((l) => l.startsWith(' ') && l.includes('='));
  if (!line) return null;
  const space = line.indexOf(' ', 1);
  const facts = new Map<string, string>();
  for (const fact of (space < 0 ? line : line.slice(1, space)).split(';')) {
    const eq = fact.indexOf('=');
    if (eq > 0) facts.set(fact.slice(0, eq).toLowerCase(), fact.slice(eq + 1));
  }
  const rawType = (facts.get('type') ?? '').toLowerCase();
  const type: RemoteEntry['type'] =
    rawType === 'file'
      ? 'file'
      : rawType === 'dir' || rawType === 'cdir' || rawType === 'pdir'
        ? 'directory'
        : rawType.includes('symlink') || rawType.includes('slink')
          ? 'symlink'
          : 'other';
  const size = Number.parseInt(facts.get('size') ?? '0', 10);
  const mode = Number.parseInt(facts.get('unix.mode') ?? '', 8);
  return {
    name: posix.basename(path) || path,
    type,
    size: Number.isFinite(size) && size >= 0 ? size : 0,
    mtimeMs: parseMlsxTime(facts.get('modify') ?? ''),
    mode: Number.isFinite(mode) ? mode & 0o7777 : 0,
  };
}

/**
 * A RemoteFs over one basic-ftp control connection, in passive mode only.
 *
 * Writes from an offset: offset 0 sends STOR. A larger offset sends APPE when
 * it equals the remote file's current size (the usual resume case, and the
 * one servers implement most consistently), and REST + STOR otherwise. An
 * offset past the end of the remote file is refused, because it would leave
 * a hole.
 *
 * Aborting a read or write closes the control connection: FTP has no
 * dependable way to stop one transfer and keep the session. The session is
 * then `closed` and the engine opens a new one.
 */
export class FtpFs implements RemoteFs {
  private restAt: number | null = null;
  private broken = false;

  private constructor(
    private readonly client: Client,
    private readonly features: Map<string, string>,
    /** Fingerprint of the control connection's certificate. Null without TLS. */
    readonly fingerprint: string | null,
  ) {
    this.guardTransfers();
  }

  get closed(): boolean {
    return this.broken || this.client.closed;
  }

  /**
   * Connects and logs in. With TLS, the certificate is checked through
   * `checkCertificate` before USER is sent. Rejects with an FtpOpenError.
   */
  static async open(options: FtpSessionOptions): Promise<FtpFs> {
    const client = new Client(options.timeoutMs ?? 30_000);
    const tlsOptions = { host: options.host, rejectUnauthorized: false };
    let fingerprint: string | null = null;
    try {
      try {
        if (options.security === 'implicit') {
          await client.connectImplicitTLS(options.host, options.port, { ...tlsOptions });
        } else {
          await client.connect(options.host, options.port);
          if (options.security === 'explicit') await client.useTLS({ ...tlsOptions });
        }
      } catch (error) {
        throw new FtpOpenError(messageOf(error), 'network');
      }
      if (options.security !== 'none') {
        const socket = client.ftp.socket;
        const certificate =
          socket instanceof TLSSocket ? describePeerCertificate(socket, options.host) : null;
        if (!certificate) {
          throw new FtpOpenError('The server sent no TLS certificate', 'certificate');
        }
        const accepted = options.checkCertificate
          ? await options.checkCertificate(certificate)
          : false;
        if (!accepted)
          throw new FtpOpenError('The server certificate was not accepted', 'certificate');
        fingerprint = certificate.fingerprint;
      }
      options.onAuthenticating?.();
      let features: Map<string, string>;
      try {
        // Some servers want UTF-8 switched on before USER for non-ASCII names.
        await client.sendIgnoringError('OPTS UTF8 ON');
        try {
          await client.login(options.username, options.password);
        } catch (error) {
          const code = replyCode(error);
          if (code !== null && code >= 500 && code < 600) {
            throw new FtpOpenError(messageOf(error), 'auth');
          }
          throw error;
        }
        features = await client.features();
        client.availableListCommands = features.has('MLST')
          ? ['MLSD', 'LIST -a', 'LIST']
          : ['LIST -a', 'LIST'];
        await client.send('TYPE I');
        await client.sendIgnoringError('OPTS UTF8 ON');
        if (features.has('MLST')) {
          await client.sendIgnoringError('OPTS MLST type;size;modify;unix.mode;');
        }
        if (options.security !== 'none') {
          // Refused protection would leave data connections in clear text, so these are not optional.
          await client.send('PBSZ 0');
          await client.send('PROT P');
        }
      } catch (error) {
        if (error instanceof FtpOpenError) throw error;
        throw new FtpOpenError(messageOf(error), 'network');
      }
      return new FtpFs(client, features, fingerprint);
    } catch (error) {
      client.close();
      throw error;
    }
  }

  /**
   * basic-ftp swaps `prepareTransfer` once it found a working passive mode,
   * so it is kept behind an accessor that always adds two steps: the data
   * connection must show the control connection's certificate, and a pending
   * REST is sent right before the transfer command.
   */
  private guardTransfers(): void {
    let inner: TransferStrategy = this.client.prepareTransfer;
    const guarded: TransferStrategy = async (ftp) => {
      const response = await inner(ftp);
      const data = ftp.dataSocket;
      if (this.fingerprint !== null) {
        if (!(data instanceof TLSSocket)) throw new Error('The data connection is not encrypted');
        this.checkDataCertificate(data, ftp);
      }
      const rest = this.restAt;
      this.restAt = null;
      if (rest !== null) await ftp.request(`REST ${rest}`);
      return response;
    };
    Object.defineProperty(this.client, 'prepareTransfer', {
      get: () => guarded,
      set: (strategy: TransferStrategy) => {
        inner = strategy;
      },
      configurable: true,
    });
  }

  private checkDataCertificate(socket: TLSSocket, ftp: FTPContext): void {
    const expected = this.fingerprint;
    const check = (): void => {
      const seen = socket.getPeerCertificate()?.fingerprint256;
      // A resumed session may not repeat the certificate. It was set up by the checked control connection.
      if (seen ? seen === expected : socket.isSessionReused()) return;
      ftp.closeWithError(new Error('The data connection presented a different certificate'));
    };
    // basic-ftp hands over the data socket right after the TCP connect, in the
    // same turn of the event loop, so the handshake cannot have finished yet.
    socket.once('secureConnect', check);
  }

  private async run<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (this.client.closed) this.broken = true;
      throw error;
    }
  }

  async realpath(path: string): Promise<string> {
    return this.run(async () => {
      const home = await this.client.pwd();
      if (path === '.' || path === '') return home;
      try {
        await this.client.cd(path);
        const resolved = await this.client.pwd();
        await this.client.cd(home);
        return resolved;
      } catch (error) {
        if (replyCode(error) === null) throw error;
        // Not a folder (or missing): resolve it by name only.
        return posix.resolve(home, path);
      }
    });
  }

  async list(path: string): Promise<RemoteEntry[]> {
    return this.run(async () => {
      const infos = await this.client.list(path);
      return infos.filter((info) => info.name !== '.' && info.name !== '..').map(toEntry);
    });
  }

  async stat(path: string): Promise<RemoteEntry | null> {
    return this.run(async () => {
      if (this.features.has('MLST')) {
        try {
          const response = await this.client.send(`MLST ${path}`);
          return parseMlst(response.message, path);
        } catch (error) {
          if (replyCode(error) === null) throw error;
          return null;
        }
      }
      return this.statWithoutMlst(path);
    });
  }

  private async statWithoutMlst(path: string): Promise<RemoteEntry | null> {
    const name = posix.basename(path) || path;
    try {
      const size = await this.client.size(path);
      let mtimeMs = 0;
      if (this.features.has('MDTM')) {
        mtimeMs = await this.client.lastMod(path).then(
          (date) => date.getTime(),
          (error: unknown) => {
            if (replyCode(error) === null) throw error;
            return 0;
          },
        );
      }
      return { name, type: 'file', size, mtimeMs, mode: 0 };
    } catch (error) {
      if (replyCode(error) === null) throw error;
    }
    // SIZE refuses folders, so try to enter it.
    const home = await this.client.pwd();
    try {
      await this.client.cd(path);
    } catch (error) {
      if (replyCode(error) === null) throw error;
      return null;
    }
    await this.client.cd(home);
    return { name, type: 'directory', size: 0, mtimeMs: 0, mode: 0 };
  }

  async mkdir(path: string): Promise<void> {
    await this.run(() => this.client.send(`MKD ${path}`));
  }

  async rename(from: string, to: string): Promise<void> {
    await this.run(() => this.client.rename(from, to));
  }

  async removeFile(path: string): Promise<void> {
    await this.run(() => this.client.remove(path));
  }

  async removeDir(path: string): Promise<void> {
    await this.run(() => this.client.removeEmptyDir(path));
  }

  async *read(path: string, offset: number, signal: AbortSignal): AsyncIterable<Uint8Array> {
    if (signal.aborted) throw abortError(signal);
    const sink = new PassThrough({ highWaterMark: 256 * 1024 });
    const onAbort = (): void => {
      this.broken = true;
      this.client.close();
      sink.destroy(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    let finished = false;
    const download = this.client.downloadTo(sink, path, offset);
    // Keep a rejection that happens while the consumer is busy from going unhandled.
    download.catch(() => undefined);
    try {
      for await (const chunk of sink) yield chunk as Buffer;
      await download;
      finished = true;
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      if (this.client.closed) this.broken = true;
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!finished && !this.client.closed) {
        // The consumer stopped early. The transfer cannot be stopped cleanly.
        this.broken = true;
        this.client.close();
      }
    }
  }

  async write(
    path: string,
    data: AsyncIterable<Uint8Array>,
    offset: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) throw abortError(signal);
    await this.run(async () => {
      let append = false;
      if (offset > 0) {
        const size = await this.client.size(path).catch((error: unknown) => {
          if (replyCode(error) === null) throw error;
          return null;
        });
        if (size === null || size < offset) {
          throw new Error(`Cannot write ${path} from byte ${offset}: the remote file is shorter`);
        }
        append = size === offset;
        if (!append) this.restAt = offset;
      }
      const source = Readable.from(data, { objectMode: false });
      const onAbort = (): void => {
        this.broken = true;
        this.client.close();
        source.destroy(abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        if (append) await this.client.appendFrom(source, path);
        else await this.client.uploadFrom(source, path);
      } catch (error) {
        if (signal.aborted) throw abortError(signal);
        throw error;
      } finally {
        this.restAt = null;
        signal.removeEventListener('abort', onAbort);
      }
    });
  }

  async close(): Promise<void> {
    this.broken = true;
    this.client.close();
  }
}
