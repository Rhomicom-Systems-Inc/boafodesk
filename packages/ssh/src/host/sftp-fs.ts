import { posix } from 'node:path';
import type { RemoteEntry, RemoteFs } from '@boafodesk/contracts';
import { utils, type Attributes, type Client, type FileEntry, type SFTPWrapper } from 'ssh2';
import { entryType } from './sftp';

/** Bytes per SFTP read or write request. Fits every server's packet limit. */
const CHUNK = 32 * 1024;
/** SFTP requests kept in flight per file, as for the sidebar's transfers. */
const WINDOW = 16;

const { STATUS_CODE } = utils.sftp;

function abortError(): Error {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return error;
}

function call<T>(
  run: (cb: (error: Error | null | undefined, value: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) =>
    run((error, value) => (error ? reject(error) : resolve(value))),
  );
}

function done(run: (cb: (error: Error | null | undefined) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
}

/** Settles with `promise`, or rejects with an AbortError as soon as `signal` aborts. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown }).code === STATUS_CODE.NO_SUCH_FILE;
}

function toEntry(name: string, attrs: Attributes): RemoteEntry {
  return {
    name,
    type: entryType(attrs.mode),
    size: attrs.size ?? 0,
    mtimeMs: (attrs.mtime ?? 0) * 1000,
    mode: attrs.mode & 0o7777,
  };
}

/**
 * The transfer engine's view of one SFTP channel. Each instance owns its own
 * channel on a shared SSH connection, so several can transfer in parallel.
 * Closing it ends the channel only; the SSH connection stays up.
 */
export class SftpFs implements RemoteFs {
  private ended = false;

  constructor(
    private readonly sftp: SFTPWrapper,
    client: Client,
  ) {
    const end = (): void => {
      this.ended = true;
      // Many channels come and go on one connection: do not pile up listeners on it.
      client.off('close', end);
      client.off('end', end);
    };
    sftp.once('close', end);
    sftp.once('end', end);
    client.once('close', end);
    client.once('end', end);
  }

  get closed(): boolean {
    return this.ended;
  }

  close(): Promise<void> {
    if (!this.ended) {
      this.ended = true;
      this.sftp.end();
    }
    return Promise.resolve();
  }

  private check(): SFTPWrapper {
    if (this.ended) throw new Error('The SFTP session is closed');
    return this.sftp;
  }

  async realpath(path: string): Promise<string> {
    const sftp = this.check();
    return call<string>((cb) => sftp.realpath(path, cb));
  }

  async list(path: string): Promise<RemoteEntry[]> {
    const sftp = this.check();
    const list = await call<FileEntry[]>((cb) => sftp.readdir(path, cb));
    return list
      .filter((entry) => entry.filename !== '.' && entry.filename !== '..')
      .map((entry) => toEntry(entry.filename, entry.attrs));
  }

  /** Follows symlinks. A symlink whose target is missing is reported as a symlink. */
  async stat(path: string): Promise<RemoteEntry | null> {
    const sftp = this.check();
    const name = posix.basename(path) || path;
    try {
      return toEntry(name, await call<Attributes>((cb) => sftp.stat(path, cb)));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    try {
      return toEntry(name, await call<Attributes>((cb) => sftp.lstat(path, cb)));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async mkdir(path: string): Promise<void> {
    const sftp = this.check();
    await done((cb) => sftp.mkdir(path, cb));
  }

  async rename(from: string, to: string): Promise<void> {
    const sftp = this.check();
    await done((cb) => sftp.rename(from, to, cb));
  }

  async removeFile(path: string): Promise<void> {
    const sftp = this.check();
    await done((cb) => sftp.unlink(path, cb));
  }

  async removeDir(path: string): Promise<void> {
    const sftp = this.check();
    await done((cb) => sftp.rmdir(path, cb));
  }

  /**
   * Reads from `offset` to the end, with up to WINDOW requests in flight.
   * Chunks are yielded in file order.
   */
  async *read(path: string, offset: number, signal: AbortSignal): AsyncIterable<Uint8Array> {
    const sftp = this.check();
    const handle = await unlessAborted(
      call<Buffer>((cb) => sftp.open(path, 'r', cb)),
      signal,
    );
    try {
      const size = (
        await unlessAborted(
          call<Attributes>((cb) => sftp.fstat(handle, cb)),
          signal,
        )
      ).size;
      const pending: { length: number; data: Promise<Buffer> }[] = [];
      let next = offset;
      const issue = (): void => {
        // Without a known size, read one chunk at a time until the end.
        const limit = size ?? next + CHUNK;
        while (pending.length < WINDOW && next < limit) {
          const length = Math.min(CHUNK, limit - next);
          const data = readFully(sftp, handle, next, length);
          // Requests left behind after an error or abort must not reject unhandled.
          data.catch(() => undefined);
          pending.push({ length, data });
          next += length;
        }
      };
      issue();
      let short = false;
      for (let head = pending.shift(); head; head = pending.shift()) {
        const data = await unlessAborted(head.data, signal);
        if (data.length > 0) yield data;
        if (data.length < head.length) {
          // The file shrank since fstat: later requests are past its end.
          short = true;
          break;
        }
        issue();
      }
      if (short || size === undefined) return;
      // The file may have grown since fstat: copy the rest too.
      for (;;) {
        const data = await unlessAborted(readFully(sftp, handle, next, CHUNK), signal);
        if (data.length === 0) return;
        next += data.length;
        yield data;
      }
    } finally {
      this.release(handle);
    }
  }

  /**
   * Writes `data` at `offset`, with up to WINDOW requests in flight. Offset 0
   * creates or truncates the file. A larger offset keeps the first `offset`
   * bytes: the file is opened without truncating and then cut to that size.
   */
  async write(
    path: string,
    data: AsyncIterable<Uint8Array>,
    offset: number,
    signal: AbortSignal,
  ): Promise<void> {
    const sftp = this.check();
    const flags = offset === 0 ? 'w' : 'r+';
    const handle = await unlessAborted(
      call<Buffer>((cb) => sftp.open(path, flags, cb)),
      signal,
    );
    const source = data[Symbol.asyncIterator]();
    let finished = false;
    try {
      if (offset > 0) {
        await unlessAborted(
          done((cb) => sftp.fsetstat(handle, { size: offset }, cb)),
          signal,
        );
      }
      const running = new Set<Promise<void>>();
      let failure: unknown = null;
      const wait = async (): Promise<void> => {
        await unlessAborted(Promise.race(running), signal);
        if (failure !== null) throw failure;
      };
      let position = offset;
      for (;;) {
        const step = await unlessAborted(source.next(), signal);
        if (step.done) {
          finished = true;
          break;
        }
        const chunk = Buffer.from(step.value.buffer, step.value.byteOffset, step.value.byteLength);
        for (let start = 0; start < chunk.length; start += CHUNK) {
          if (failure !== null) throw failure;
          const piece = chunk.subarray(start, start + CHUNK);
          const at = position;
          position += piece.length;
          const request = done((cb) => sftp.write(handle, piece, 0, piece.length, at, cb)).then(
            () => undefined,
            (error: unknown) => {
              failure ??= error;
            },
          );
          running.add(request);
          void request.then(() => running.delete(request));
          if (running.size >= WINDOW) await wait();
        }
      }
      await unlessAborted(Promise.all(running), signal);
      if (failure !== null) throw failure;
      if (!signal.aborted) await done((cb) => sftp.close(handle, cb));
    } catch (error) {
      if (!finished) void Promise.resolve(source.return?.()).catch(() => undefined);
      this.release(handle);
      throw error;
    }
  }

  /**
   * Closes a file handle without waiting for the answer, so an abort returns
   * at once even when the server is slow or gone.
   */
  private release(handle: Buffer): void {
    if (this.ended) return;
    done((cb) => this.sftp.close(handle, cb)).catch(() => undefined);
  }
}

/** Reads `length` bytes at `position`, or fewer at the end of the file. */
async function readFully(
  sftp: SFTPWrapper,
  handle: Buffer,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const count = await new Promise<number>((resolve, reject) =>
      sftp.read(handle, buffer, filled, length - filled, position + filled, (error, bytes) =>
        error ? reject(error) : resolve(bytes),
      ),
    );
    if (count === 0) break;
    filled += count;
  }
  return buffer.subarray(0, filled);
}
