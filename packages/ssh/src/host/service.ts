import { randomUUID } from 'node:crypto';
import type {
  CreateRemoteHostExtension,
  RemoteFs,
  RemoteHostExtension,
  RemoteHostExtensionContext,
  RemoteHostPort,
  TunnelStream,
} from '@boafodesk/contracts';
import { Connection, type ConnectionHost } from './connection';
import type { HostCall, HostEvent, HostReply, HostRequest } from './protocol';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ExtensionName = 'transfer' | 'vnc';

/** How long shutdown waits for the extensions to stop their work. */
export const EXTENSION_SHUTDOWN_MS = 2_000;

/**
 * Everything the remote-host process does, without Electron: it receives
 * requests through `handle` and sends events through `emit`. remote-host.ts
 * wires it to process.parentPort; tests call it directly.
 */
export class RemoteHostService {
  private readonly connections = new Map<string, Connection>();
  private readonly waiting = new Map<string, (reply: HostReply) => void>();
  /** Which connection each waiting question belongs to, to cancel them when it closes. */
  private readonly waitingOwner = new Map<string, string>();
  private readonly transferOwner = new Map<string, string>();
  private readonly extensions = new Map<ExtensionName, RemoteHostExtension>();

  constructor(
    private readonly emit: (event: HostEvent) => void,
    /** Code that runs beside the connections: the transfer engine (M3). */
    readonly createExtension?: CreateRemoteHostExtension,
    /** The VNC bridge (M5.6). */
    readonly createVncExtension?: CreateRemoteHostExtension,
  ) {}

  /** `ports` are MessagePorts that came with the request, passed to the extension it names. */
  handle(request: HostRequest, ports: readonly RemoteHostPort[] = []): void {
    switch (request.type) {
      case 'connect': {
        if (this.connections.has(request.id)) {
          this.emit({ type: 'closed', id: request.id, error: 'Duplicate connection id' });
          return;
        }
        const connection = new Connection(request.id, request.plan, this.hostFor(request.id));
        this.connections.set(request.id, connection);
        void connection.start();
        return;
      }
      case 'reply': {
        const resolve = this.waiting.get(request.requestId);
        this.waiting.delete(request.requestId);
        this.waitingOwner.delete(request.requestId);
        resolve?.(request.reply);
        return;
      }
      case 'write':
        this.connections.get(request.id)?.write(request.data);
        return;
      case 'resize':
        this.connections.get(request.id)?.resize(request.cols, request.rows);
        return;
      case 'disconnect':
        this.connections.get(request.id)?.disconnect();
        return;
      case 'call':
        this.call(request.id, request.call).then(
          (value) => this.emit({ type: 'result', requestId: request.requestId, ok: true, value }),
          (error: unknown) =>
            this.emit({
              type: 'result',
              requestId: request.requestId,
              ok: false,
              error: describe(error),
            }),
        );
        return;
      case 'cancelTransfer': {
        const owner = this.transferOwner.get(request.transferId);
        if (owner) this.connections.get(owner)?.cancelTransfer(request.transferId);
        return;
      }
      case 'transfer':
        this.ensureExtension('transfer')?.handle(request.message, ports);
        return;
      case 'vnc':
        this.ensureExtension('vnc')?.handle(request.message, ports);
        return;
      case 'shutdown':
        void this.shutdown();
        return;
    }
  }

  /**
   * Closes every connection, then gives the extensions up to
   * EXTENSION_SHUTDOWN_MS to finish.
   */
  async shutdown(): Promise<void> {
    for (const connection of [...this.connections.values()]) connection.disconnect();
    const extensions = [...this.extensions.values()];
    if (extensions.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, EXTENSION_SHUTDOWN_MS);
    });
    try {
      await Promise.race([Promise.allSettled(extensions.map((e) => e.shutdown())), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Creates an extension on its first message, so SSH keeps working even if
   * the extension cannot start.
   */
  private ensureExtension(name: ExtensionName): RemoteHostExtension | null {
    const existing = this.extensions.get(name);
    if (existing) return existing;
    const create = name === 'transfer' ? this.createExtension : this.createVncExtension;
    if (!create) return null;
    const context: RemoteHostExtensionContext = {
      emit: (event) =>
        this.emit(name === 'transfer' ? { type: 'transfer', event } : { type: 'vnc', event }),
      openSftp: (connectionId) => this.openSftp(connectionId),
      openTunnel: (connectionId, host, port) => this.openTunnel(connectionId, host, port),
    };
    const extension = create(context);
    this.extensions.set(name, extension);
    return extension;
  }

  private async openTunnel(
    connectionId: string,
    host: string,
    port: number,
  ): Promise<TunnelStream> {
    const connection = this.connections.get(connectionId);
    if (!connection) throw new Error('Unknown SSH connection');
    return connection.openTunnel(host, port);
  }

  private openSftp(connectionId: string): Promise<RemoteFs> {
    const connection = this.connections.get(connectionId);
    if (!connection) return Promise.reject(new Error('Unknown SSH connection'));
    return connection.openSftpFs();
  }

  get size(): number {
    return this.connections.size;
  }

  private hostFor(id: string): ConnectionHost {
    return {
      emit: (event) => {
        if (event.type === 'closed') this.onClosed(id);
        if (event.type === 'progress' && event.progress.state !== 'running') {
          this.transferOwner.delete(event.progress.transferId);
        }
        this.emit(event);
      },
      request: (event) => {
        const requestId = randomUUID();
        const reply = new Promise<HostReply>((resolve) => {
          this.waiting.set(requestId, resolve);
          this.waitingOwner.set(requestId, id);
        });
        this.emit({ ...event, id, requestId });
        return { requestId, reply };
      },
    };
  }

  private onClosed(id: string): void {
    this.connections.delete(id);
    for (const extension of this.extensions.values()) {
      try {
        extension.connectionClosed(id);
      } catch (error) {
        // The connection's own events must still reach main.
        console.error('remote-host: extension failed on connectionClosed:', describe(error));
      }
    }
    for (const [requestId, owner] of this.waitingOwner) {
      if (owner !== id) continue;
      this.waitingOwner.delete(requestId);
      const resolve = this.waiting.get(requestId);
      this.waiting.delete(requestId);
      resolve?.({ kind: 'cancel' });
    }
  }

  private async call(id: string, call: HostCall): Promise<unknown> {
    const connection = this.connections.get(id);
    if (!connection) throw new Error('Unknown connection');
    switch (call.op) {
      case 'forwardStart':
        return connection.startForward(call.forwardId, call.spec);
      case 'forwardStop':
        await connection.stopForward(call.forwardId);
        return null;
      case 'realpath':
        return { path: await connection.requireSftp().realpath(call.path) };
      case 'list':
        return connection.requireSftp().list(call.path);
      case 'mkdir':
        await connection.requireSftp().mkdir(call.path);
        return null;
      case 'rename':
        await connection.requireSftp().rename(call.from, call.to);
        return null;
      case 'delete':
        await connection.requireSftp().delete(call.path);
        return null;
      case 'upload':
        connection.startTransfer(call.transferId, 'upload', (sftp, reporter, signal) =>
          sftp.upload(call.localPaths, call.remoteDir, reporter, signal),
        );
        this.transferOwner.set(call.transferId, id);
        return null;
      case 'download':
        connection.startTransfer(call.transferId, 'download', (sftp, reporter, signal) =>
          sftp.download(call.remotePaths, call.localDir, reporter, signal),
        );
        this.transferOwner.set(call.transferId, id);
        return null;
    }
  }
}
