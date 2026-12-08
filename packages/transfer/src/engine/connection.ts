import type { RemoteFs } from '@boafodesk/contracts';

export const CONNECTION_CLOSED = 'Connection closed';

export interface ConnectionOptions {
  id: string;
  kind: 'ftp' | 'sftp';
  /** Label shown in the queue. */
  server: string;
  /** Opens a new session to the server. */
  open: () => Promise<RemoteFs>;
  /** Parallel transfer sessions allowed now. */
  limit: () => number;
}

async function closeQuietly(fs: RemoteFs): Promise<void> {
  try {
    await fs.close();
  } catch (error) {
    console.error('Closing a remote session failed:', error);
  }
}

/**
 * The sessions of one SFTP or FTP connection: one browse session for file
 * operations, run one at a time, and a pool of transfer sessions. Sessions
 * that broke are dropped and opened again when next needed.
 */
export class Connection {
  readonly id: string;
  readonly kind: 'ftp' | 'sftp';
  readonly server: string;
  private readonly openSession: () => Promise<RemoteFs>;
  readonly limit: () => number;
  private browse: RemoteFs | null = null;
  private browseChain: Promise<unknown> = Promise.resolve();
  private readonly idle: RemoteFs[] = [];
  private readonly busy = new Set<RemoteFs>();
  private readonly lifetime = new AbortController();

  constructor(options: ConnectionOptions) {
    this.id = options.id;
    this.kind = options.kind;
    this.server = options.server;
    this.openSession = options.open;
    this.limit = options.limit;
  }

  get closed(): boolean {
    return this.lifetime.signal.aborted;
  }

  /** Aborted when the connection closes. */
  get signal(): AbortSignal {
    return this.lifetime.signal;
  }

  /** Uses an already open session (the one FTP logged in with) for browsing. */
  adoptBrowse(fs: RemoteFs): void {
    this.browse = fs;
  }

  private async open(): Promise<RemoteFs> {
    if (this.closed) throw new Error(CONNECTION_CLOSED);
    const fs = await this.openSession();
    if (this.closed) {
      await closeQuietly(fs);
      throw new Error(CONNECTION_CLOSED);
    }
    return fs;
  }

  /**
   * Runs `action` on the browse session after every earlier one finished.
   * With `retry`, an action that failed because a session that had been idle
   * broke runs once more on a new session: servers drop idle connections.
   */
  withBrowse<T>(action: (fs: RemoteFs) => Promise<T>, retry = false): Promise<T> {
    const run = this.browseChain.then(() => this.runBrowse(action, retry));
    this.browseChain = run.catch(() => undefined);
    return run;
  }

  private async runBrowse<T>(action: (fs: RemoteFs) => Promise<T>, retry: boolean): Promise<T> {
    let fs = this.browse;
    const reused = fs !== null && !fs.closed;
    if (!fs || fs.closed) {
      this.browse = null;
      fs = await this.open();
      this.browse = fs;
    }
    try {
      return await action(fs);
    } catch (error) {
      if (this.closed) throw new Error(CONNECTION_CLOSED, { cause: error });
      if (!fs.closed || !retry || !reused) throw error;
      this.browse = null;
      const fresh = await this.open();
      this.browse = fresh;
      return action(fresh);
    }
  }

  /** A transfer session for one job. Give it back with `release`. */
  async acquire(): Promise<RemoteFs> {
    let fs: RemoteFs | undefined;
    while ((fs = this.idle.pop()) !== undefined) {
      if (!fs.closed) break;
    }
    fs ??= await this.open();
    this.busy.add(fs);
    return fs;
  }

  release(fs: RemoteFs): void {
    this.busy.delete(fs);
    if (fs.closed) return;
    if (this.closed || this.idle.length + this.busy.size >= this.limit()) {
      void closeQuietly(fs);
      return;
    }
    this.idle.push(fs);
  }

  /** Closes every session. Running operations fail. */
  async close(): Promise<void> {
    if (!this.closed) this.lifetime.abort();
    const sessions = [...this.idle.splice(0), ...this.busy];
    this.busy.clear();
    if (this.browse) sessions.push(this.browse);
    this.browse = null;
    await Promise.all(sessions.map(closeQuietly));
  }
}
