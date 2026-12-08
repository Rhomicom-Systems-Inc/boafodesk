import { posix } from 'node:path';
import type { RemoteEntry, RemoteFs } from '@boafodesk/contracts';
import { abortError } from '../abort';

/**
 * An in-memory remote file system for queue tests. Sessions share one tree,
 * count how they are used and can be broken at any point.
 */

interface Node {
  type: 'file' | 'directory' | 'symlink';
  data: Buffer;
  mtimeMs: number;
  /** For symlinks: the path they point to. */
  target?: string;
}

export interface ChunkInfo {
  op: 'read' | 'write';
  path: string;
  /** Byte position of the chunk in the file. */
  position: number;
  session: MemoryFs;
}

export class MemoryServer {
  readonly nodes = new Map<string, Node>([
    ['/', { type: 'directory', data: Buffer.alloc(0), mtimeMs: 0 }],
  ]);
  readonly sessions = new Set<MemoryFs>();
  /** Sessions opened so far. */
  opened = 0;
  /** The next this many `open` calls fail. */
  failOpens = 0;
  chunkSize = 16 * 1024;
  /** Reads and writes call this before each chunk. It may wait or throw. */
  beforeChunk: ((info: ChunkInfo) => void | Promise<void>) | null = null;
  /** Every read: path and offset. */
  readonly reads: Array<{ path: string; offset: number }> = [];
  /** Every write: path and offset. */
  readonly writes: Array<{ path: string; offset: number }> = [];

  async open(): Promise<MemoryFs> {
    if (this.failOpens > 0) {
      this.failOpens -= 1;
      throw new Error('Connection refused');
    }
    this.opened += 1;
    const fs = new MemoryFs(this);
    this.sessions.add(fs);
    return fs;
  }

  /** Breaks every open session, as a lost network would. */
  breakAll(): void {
    for (const fs of this.sessions) fs.breakSession();
    this.sessions.clear();
  }

  mkdirp(path: string, mtimeMs = 1_000): void {
    let current = '';
    for (const part of path.split('/').filter(Boolean)) {
      current += `/${part}`;
      if (!this.nodes.has(current)) {
        this.nodes.set(current, { type: 'directory', data: Buffer.alloc(0), mtimeMs });
      }
    }
  }

  writeFile(path: string, data: Buffer | string, mtimeMs = 1_000): void {
    this.mkdirp(posix.dirname(path));
    this.nodes.set(path, { type: 'file', data: Buffer.from(data), mtimeMs });
  }

  symlink(path: string, target: string): void {
    this.mkdirp(posix.dirname(path));
    this.nodes.set(path, { type: 'symlink', data: Buffer.alloc(0), mtimeMs: 1_000, target });
  }

  readFile(path: string): Buffer | null {
    const node = this.nodes.get(path);
    return node?.type === 'file' ? node.data : null;
  }
}

function entry(path: string, node: Node): RemoteEntry {
  return {
    name: posix.basename(path),
    type: node.type,
    size: node.data.length,
    mtimeMs: node.mtimeMs,
    mode: node.type === 'directory' ? 0o755 : 0o644,
  };
}

export class MemoryFs implements RemoteFs {
  private broken = false;

  constructor(private readonly server: MemoryServer) {}

  get closed(): boolean {
    return this.broken;
  }

  breakSession(): void {
    this.broken = true;
  }

  private check(): void {
    if (this.broken) throw new Error('Session closed');
  }

  private node(path: string): Node {
    const node = this.server.nodes.get(path);
    if (!node) throw new Error(`No such file: ${path}`);
    return node;
  }

  async realpath(path: string): Promise<string> {
    this.check();
    return posix.resolve('/', path);
  }

  async list(path: string): Promise<RemoteEntry[]> {
    this.check();
    if (this.node(path).type !== 'directory') throw new Error(`Not a folder: ${path}`);
    const prefix = path === '/' ? '/' : `${path}/`;
    const result: RemoteEntry[] = [];
    for (const [key, node] of this.server.nodes) {
      if (key !== '/' && key.startsWith(prefix) && !key.slice(prefix.length).includes('/')) {
        result.push(entry(key, node));
      }
    }
    return result;
  }

  async stat(path: string): Promise<RemoteEntry | null> {
    this.check();
    const node = this.server.nodes.get(path);
    // stat follows symlinks, as SFTP stat does.
    if (node?.type === 'symlink' && node.target) {
      const target = this.server.nodes.get(node.target);
      if (!target) return null;
      return { ...entry(node.target, target), name: posix.basename(path) };
    }
    return node ? entry(path, node) : null;
  }

  async mkdir(path: string): Promise<void> {
    this.check();
    if (this.server.nodes.has(path)) throw new Error(`Exists: ${path}`);
    this.node(posix.dirname(path));
    this.server.nodes.set(path, { type: 'directory', data: Buffer.alloc(0), mtimeMs: Date.now() });
  }

  async rename(from: string, to: string): Promise<void> {
    this.check();
    const node = this.node(from);
    this.server.nodes.delete(from);
    this.server.nodes.set(to, node);
  }

  async removeFile(path: string): Promise<void> {
    this.check();
    if (this.node(path).type === 'directory') throw new Error(`Is a folder: ${path}`);
    this.server.nodes.delete(path);
  }

  async removeDir(path: string): Promise<void> {
    this.check();
    if ((await this.list(path)).length > 0) throw new Error(`Not empty: ${path}`);
    this.server.nodes.delete(path);
  }

  async *read(path: string, offset: number, signal: AbortSignal): AsyncIterable<Uint8Array> {
    this.check();
    this.server.reads.push({ path, offset });
    const node = this.node(path);
    for (let position = offset; position < node.data.length; position += this.server.chunkSize) {
      await this.server.beforeChunk?.({ op: 'read', path, position, session: this });
      if (signal.aborted) {
        this.broken = true;
        throw abortError(signal);
      }
      this.check();
      yield node.data.subarray(position, position + this.server.chunkSize);
    }
  }

  async write(
    path: string,
    data: AsyncIterable<Uint8Array>,
    offset: number,
    signal: AbortSignal,
  ): Promise<void> {
    this.check();
    this.server.writes.push({ path, offset });
    const existing = this.server.nodes.get(path);
    if (offset > (existing?.data.length ?? 0)) throw new Error('Offset past the end of the file');
    const node: Node = {
      type: 'file',
      data: offset > 0 && existing ? existing.data.subarray(0, offset) : Buffer.alloc(0),
      mtimeMs: Date.now(),
    };
    this.server.nodes.set(path, node);
    let position = offset;
    for await (const chunk of data) {
      await this.server.beforeChunk?.({ op: 'write', path, position, session: this });
      if (signal.aborted) {
        this.broken = true;
        throw abortError(signal);
      }
      this.check();
      node.data = Buffer.concat([node.data, Buffer.from(chunk)]);
      node.mtimeMs = Date.now();
      position += chunk.length;
    }
  }

  async close(): Promise<void> {
    this.broken = true;
    this.server.sessions.delete(this);
  }
}
