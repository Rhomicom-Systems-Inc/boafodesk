import { lstat, mkdir, open, readdir, stat, type FileHandle } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { posix } from 'node:path';
import type { RemoteEntry, TransferProgress } from '@boafodesk/contracts';
import type { Attributes, Client, FileEntry, SFTPWrapper } from 'ssh2';

/** Bytes per SFTP read or write request. Fits every server's packet limit. */
const CHUNK = 32 * 1024;
/** SFTP requests kept in flight per file. */
const WINDOW = 16;
/** Least time between two "running" progress reports of one transfer. */
export const PROGRESS_INTERVAL_MS = 100;

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;

export function entryType(mode: number): RemoteEntry['type'] {
  switch (mode & S_IFMT) {
    case S_IFDIR:
      return 'directory';
    case S_IFREG:
      return 'file';
    case S_IFLNK:
      return 'symlink';
    default:
      return 'other';
  }
}

/**
 * A name from a remote listing is used as a local file name on download, so
 * it must be one plain path segment. A hostile server could otherwise send
 * "../x" and write outside the chosen folder.
 */
export function isSafeName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  );
}

export class TransferCancelled extends Error {
  constructor() {
    super('Transfer cancelled');
  }
}

type ProgressBase = Omit<TransferProgress, 'state' | 'error'>;

/** Collects progress of one transfer and reports at most every PROGRESS_INTERVAL_MS. */
export class ProgressReporter {
  private last = 0;
  readonly progress: ProgressBase;

  constructor(
    base: Pick<TransferProgress, 'transferId' | 'connectionId' | 'direction'>,
    private readonly emit: (progress: TransferProgress) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.progress = { ...base, file: '', filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0 };
  }

  running(force = false): void {
    const now = this.now();
    if (!force && now - this.last < PROGRESS_INTERVAL_MS) return;
    this.last = now;
    this.emit({ ...this.progress, state: 'running' });
  }

  finish(state: 'done' | 'error' | 'cancelled', error?: string): void {
    this.emit({ ...this.progress, state, ...(error !== undefined ? { error } : {}) });
  }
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

interface UploadItem {
  local: string;
  remote: string;
  kind: 'dir' | 'file';
  size: number;
}

interface DownloadItem {
  remote: string;
  local: string;
  kind: 'dir' | 'file';
  size: number;
}

/**
 * Runs up to WINDOW chunk operations at a time. Failures are kept and thrown
 * from the next `add` or from `drain`, so no rejection goes unhandled.
 */
class Window {
  private readonly running = new Set<Promise<void>>();
  private failure: unknown = null;

  async add(task: () => Promise<void>): Promise<void> {
    this.check();
    const promise = task().then(
      () => undefined,
      (error: unknown) => {
        this.failure ??= error;
      },
    );
    this.running.add(promise);
    void promise.then(() => this.running.delete(promise));
    if (this.running.size >= WINDOW) await Promise.race(this.running);
    this.check();
  }

  async drain(): Promise<void> {
    await Promise.all(this.running);
    this.check();
  }

  private check(): void {
    if (this.failure !== null) throw this.failure;
  }
}

/** SFTP on one SSH connection: opened on first use, one session per connection. */
export class SftpService {
  private session: Promise<SFTPWrapper> | null = null;

  constructor(private readonly client: Client) {}

  private get(): Promise<SFTPWrapper> {
    if (!this.session) {
      const opening = call<SFTPWrapper>((cb) => this.client.sftp(cb));
      this.session = opening;
      opening.then(
        (sftp) =>
          sftp.on('close', () => {
            if (this.session === opening) this.session = null;
          }),
        () => {
          if (this.session === opening) this.session = null;
        },
      );
    }
    return this.session;
  }

  close(): void {
    const session = this.session;
    this.session = null;
    session?.then(
      (sftp) => sftp.end(),
      () => undefined,
    );
  }

  async realpath(path: string): Promise<string> {
    const sftp = await this.get();
    return call<string>((cb) => sftp.realpath(path, cb));
  }

  async list(path: string): Promise<{ path: string; entries: RemoteEntry[] }> {
    const sftp = await this.get();
    const resolved = await call<string>((cb) => sftp.realpath(path, cb));
    const list = await call<FileEntry[]>((cb) => sftp.readdir(resolved, cb));
    const entries = list
      .filter((entry) => entry.filename !== '.' && entry.filename !== '..')
      .map((entry) => toEntry(entry.filename, entry.attrs));
    return { path: resolved, entries };
  }

  async mkdir(path: string): Promise<void> {
    const sftp = await this.get();
    await done((cb) => sftp.mkdir(path, cb));
  }

  async rename(from: string, to: string): Promise<void> {
    const sftp = await this.get();
    await done((cb) => sftp.rename(from, to, cb));
  }

  /** Deletes a file, a symlink (not its target), or a folder with everything in it. */
  async delete(path: string): Promise<void> {
    const sftp = await this.get();
    await removeTree(sftp, path);
  }

  async upload(
    localPaths: readonly string[],
    remoteDir: string,
    reporter: ProgressReporter,
    signal: AbortSignal,
  ): Promise<void> {
    const sftp = await this.get();
    const items: UploadItem[] = [];
    for (const local of localPaths) {
      await collectLocal(local, posix.join(remoteDir, basename(local)), items, signal);
    }
    const files = items.filter((item) => item.kind === 'file');
    reporter.progress.filesTotal = files.length;
    reporter.progress.bytesTotal = files.reduce((sum, item) => sum + item.size, 0);
    reporter.running(true);
    for (const item of items) {
      if (signal.aborted) throw new TransferCancelled();
      reporter.progress.file = item.remote;
      if (item.kind === 'dir') {
        await ensureRemoteDir(sftp, item.remote);
        continue;
      }
      await uploadFile(sftp, item, reporter, signal);
      reporter.progress.filesDone += 1;
      reporter.running();
    }
  }

  async download(
    remotePaths: readonly string[],
    localDir: string,
    reporter: ProgressReporter,
    signal: AbortSignal,
  ): Promise<void> {
    const sftp = await this.get();
    const items: DownloadItem[] = [];
    for (const remote of remotePaths) {
      const name = posix.basename(remote);
      if (!isSafeName(name)) throw new Error(`Cannot download ${remote}: unusable file name`);
      await collectRemote(sftp, remote, join(localDir, name), items, signal);
    }
    const files = items.filter((item) => item.kind === 'file');
    reporter.progress.filesTotal = files.length;
    reporter.progress.bytesTotal = files.reduce((sum, item) => sum + item.size, 0);
    reporter.running(true);
    for (const item of items) {
      if (signal.aborted) throw new TransferCancelled();
      reporter.progress.file = item.local;
      if (item.kind === 'dir') {
        await mkdir(item.local, { recursive: true });
        continue;
      }
      await downloadFile(sftp, item, reporter, signal);
      reporter.progress.filesDone += 1;
      reporter.running();
    }
  }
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

async function removeTree(sftp: SFTPWrapper, path: string): Promise<void> {
  const attrs = await call<Attributes>((cb) => sftp.lstat(path, cb));
  if (entryType(attrs.mode) !== 'directory') {
    await done((cb) => sftp.unlink(path, cb));
    return;
  }
  const list = await call<FileEntry[]>((cb) => sftp.readdir(path, cb));
  for (const entry of list) {
    if (!isSafeName(entry.filename)) continue;
    await removeTree(sftp, posix.join(path, entry.filename));
  }
  await done((cb) => sftp.rmdir(path, cb));
}

async function ensureRemoteDir(sftp: SFTPWrapper, path: string): Promise<void> {
  try {
    await done((cb) => sftp.mkdir(path, cb));
  } catch (error) {
    // mkdir fails if the folder already exists; that is fine, anything else is not.
    const attrs = await call<Attributes>((cb) => sftp.stat(path, cb)).catch(() => null);
    if (attrs === null || entryType(attrs.mode) !== 'directory') throw error;
  }
}

/**
 * Lists what to upload. Symlinks to files are followed; symlinks to folders
 * are not, so a link loop cannot make the walk endless.
 */
async function collectLocal(
  local: string,
  remote: string,
  items: UploadItem[],
  signal: AbortSignal,
  top = true,
): Promise<void> {
  if (signal.aborted) throw new TransferCancelled();
  const link = await lstat(local);
  const info = link.isSymbolicLink() ? await stat(local) : link;
  if (info.isDirectory()) {
    if (link.isSymbolicLink() && !top) return;
    items.push({ local, remote, kind: 'dir', size: 0 });
    const names = (await readdir(local)).sort();
    for (const name of names) {
      await collectLocal(join(local, name), posix.join(remote, name), items, signal, false);
    }
  } else if (info.isFile()) {
    items.push({ local, remote, kind: 'file', size: info.size });
  }
}

/** Lists what to download, with the same symlink rule as uploads. */
async function collectRemote(
  sftp: SFTPWrapper,
  remote: string,
  local: string,
  items: DownloadItem[],
  signal: AbortSignal,
  top = true,
): Promise<void> {
  if (signal.aborted) throw new TransferCancelled();
  const link = await call<Attributes>((cb) => sftp.lstat(remote, cb));
  const isLink = entryType(link.mode) === 'symlink';
  const info = isLink ? await call<Attributes>((cb) => sftp.stat(remote, cb)) : link;
  const type = entryType(info.mode);
  if (type === 'directory') {
    if (isLink && !top) return;
    items.push({ remote, local, kind: 'dir', size: 0 });
    const list = await call<FileEntry[]>((cb) => sftp.readdir(remote, cb));
    const names = list
      .map((entry) => entry.filename)
      .filter(isSafeName)
      .sort();
    for (const name of names) {
      await collectRemote(sftp, posix.join(remote, name), join(local, name), items, signal, false);
    }
  } else if (type === 'file') {
    items.push({ remote, local, kind: 'file', size: info.size ?? 0 });
  }
}

async function uploadFile(
  sftp: SFTPWrapper,
  item: UploadItem,
  reporter: ProgressReporter,
  signal: AbortSignal,
): Promise<void> {
  const local = await open(item.local, 'r');
  try {
    const mode = (await local.stat()).mode & 0o777;
    const handle = await call<Buffer>((cb) => sftp.open(item.remote, 'w', { mode }, cb));
    try {
      const window = new Window();
      let position = 0;
      for (;;) {
        if (signal.aborted) throw new TransferCancelled();
        const buffer = Buffer.allocUnsafe(CHUNK);
        const { bytesRead } = await local.read(buffer, 0, CHUNK, position);
        if (bytesRead === 0) break;
        const at = position;
        position += bytesRead;
        await window.add(async () => {
          await done((cb) => sftp.write(handle, buffer, 0, bytesRead, at, cb));
          reporter.progress.bytesDone += bytesRead;
          reporter.running();
        });
      }
      await window.drain();
    } finally {
      await done((cb) => sftp.close(handle, cb));
    }
  } finally {
    await local.close();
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

async function writeAll(local: FileHandle, data: Buffer, position: number): Promise<void> {
  let written = 0;
  while (written < data.length) {
    const { bytesWritten } = await local.write(
      data,
      written,
      data.length - written,
      position + written,
    );
    written += bytesWritten;
  }
}

async function downloadFile(
  sftp: SFTPWrapper,
  item: DownloadItem,
  reporter: ProgressReporter,
  signal: AbortSignal,
): Promise<void> {
  const handle = await call<Buffer>((cb) => sftp.open(item.remote, 'r', cb));
  try {
    const local = await open(item.local, 'w');
    try {
      const window = new Window();
      for (let position = 0; position < item.size; position += CHUNK) {
        if (signal.aborted) throw new TransferCancelled();
        const at = position;
        await window.add(async () => {
          const data = await readFully(sftp, handle, at, Math.min(CHUNK, item.size - at));
          await writeAll(local, data, at);
          reporter.progress.bytesDone += data.length;
          reporter.running();
        });
      }
      await window.drain();
      // The file may have grown since it was listed: copy the rest too.
      let position = item.size;
      for (;;) {
        if (signal.aborted) throw new TransferCancelled();
        const data = await readFully(sftp, handle, position, CHUNK);
        if (data.length === 0) break;
        await writeAll(local, data, position);
        position += data.length;
        reporter.progress.bytesDone += data.length;
      }
    } finally {
      await local.close();
    }
  } finally {
    await done((cb) => sftp.close(handle, cb));
  }
}
