import { connect as netConnect, createServer, type Server, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { ActiveForward, ForwardSpec } from '@boafodesk/contracts';
import type { Client, ClientChannel, TcpConnectionDetails } from 'ssh2';
import { serveSocks5 } from './socks5';

interface ForwardRecord {
  active: ActiveForward;
  server: Server | null;
  sockets: Set<Duplex>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Joins two streams both ways and destroys both when either side ends badly or closes. */
export function joinStreams(a: Duplex, b: Duplex): void {
  a.on('error', () => b.destroy());
  b.on('error', () => a.destroy());
  a.on('close', () => b.destroy());
  b.on('close', () => a.destroy());
  a.pipe(b).pipe(a);
}

function listen(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Listening socket has no port'));
        return;
      }
      resolve(address.port);
    });
  });
}

/**
 * The port forwards of one SSH connection. Local and dynamic forwards listen
 * here and open a direct-tcpip channel per socket; remote forwards ask the
 * server to listen and connect each incoming channel to the destination.
 */
export class ForwardManager {
  private readonly forwards = new Map<string, ForwardRecord>();
  private closed = false;

  constructor(
    private readonly client: Client,
    private readonly onChange: (forwards: ActiveForward[]) => void,
  ) {
    client.on('tcp connection', (details, accept, reject) =>
      this.onRemoteConnection(details, accept, reject),
    );
  }

  list(): ActiveForward[] {
    return [...this.forwards.values()].map((record) => ({ ...record.active }));
  }

  /** Starts a forward. Failures are reported in the returned state, not thrown. */
  async start(forwardId: string, spec: ForwardSpec): Promise<ActiveForward> {
    if (this.closed) throw new Error('The connection is closed');
    if (this.forwards.has(forwardId)) throw new Error('Duplicate forward id');
    const record: ForwardRecord = {
      active: { forwardId, spec, boundPort: null, state: 'starting' },
      server: null,
      sockets: new Set(),
    };
    this.forwards.set(forwardId, record);
    this.changed();
    try {
      if (spec.type === 'remote') {
        record.active.boundPort = await this.forwardIn(spec.bindHost, spec.bindPort);
      } else {
        const server = createServer((socket) => this.onLocalSocket(record, socket));
        record.server = server;
        record.active.boundPort = await listen(server, spec.bindHost, spec.bindPort);
        server.on('error', (error) => this.markError(record, error));
      }
      if (this.forwards.get(forwardId) !== record) {
        // Stopped while starting.
        await this.release(record);
        return { ...record.active, state: 'stopped' };
      }
      record.active.state = 'listening';
    } catch (error) {
      record.server?.close();
      record.server = null;
      record.active.state = 'error';
      record.active.error = message(error);
    }
    this.changed();
    return { ...record.active };
  }

  async stop(forwardId: string): Promise<void> {
    const record = this.forwards.get(forwardId);
    if (!record) throw new Error('Unknown forward');
    this.forwards.delete(forwardId);
    this.changed();
    await this.release(record);
  }

  /** Stops every forward without reporting changes. Used when the connection closes. */
  closeAll(): void {
    this.closed = true;
    for (const record of this.forwards.values()) {
      record.server?.close();
      for (const socket of record.sockets) socket.destroy();
    }
    this.forwards.clear();
  }

  private async release(record: ForwardRecord): Promise<void> {
    for (const socket of record.sockets) socket.destroy();
    record.sockets.clear();
    if (record.server) {
      const server = record.server;
      record.server = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const { spec, boundPort } = record.active;
    if (spec.type === 'remote' && boundPort !== null) {
      await new Promise<void>((resolve, reject) =>
        this.client.unforwardIn(spec.bindHost, boundPort, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    }
  }

  private forwardIn(host: string, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      this.client.forwardIn(host, port, (error, bound) => {
        if (error) reject(error);
        else resolve(bound || port);
      });
    });
  }

  private forwardOut(
    srcHost: string,
    srcPort: number,
    host: string,
    port: number,
  ): Promise<ClientChannel> {
    return new Promise((resolve, reject) => {
      this.client.forwardOut(srcHost, srcPort, host, port, (error, channel) => {
        if (error) reject(error);
        else resolve(channel);
      });
    });
  }

  private onLocalSocket(record: ForwardRecord, socket: Socket): void {
    record.sockets.add(socket);
    socket.on('close', () => record.sockets.delete(socket));
    const srcHost = socket.remoteAddress ?? '127.0.0.1';
    const srcPort = socket.remotePort ?? 0;
    const spec = record.active.spec;
    if (spec.type === 'dynamic') {
      serveSocks5(socket, async (host, port) => {
        const channel = await this.forwardOut(srcHost, srcPort, host, port);
        record.sockets.add(channel);
        channel.on('close', () => record.sockets.delete(channel));
        return channel;
      });
      return;
    }
    if (spec.type !== 'local') return;
    socket.pause();
    socket.on('error', () => socket.destroy());
    this.forwardOut(srcHost, srcPort, spec.destHost, spec.destPort).then(
      (channel) => {
        if (socket.destroyed) {
          channel.destroy();
          return;
        }
        record.sockets.add(channel);
        channel.on('close', () => record.sockets.delete(channel));
        joinStreams(socket, channel);
        socket.resume();
      },
      () => socket.destroy(),
    );
  }

  private onRemoteConnection(
    details: TcpConnectionDetails,
    accept: () => ClientChannel,
    reject: () => void,
  ): void {
    const record = [...this.forwards.values()].find(
      (r) =>
        r.active.spec.type === 'remote' &&
        r.active.state === 'listening' &&
        r.active.boundPort === details.destPort,
    );
    if (!record || record.active.spec.type !== 'remote') {
      reject();
      return;
    }
    const { destHost, destPort } = record.active.spec;
    const socket = netConnect(destPort, destHost);
    socket.once('error', () => reject());
    socket.once('connect', () => {
      socket.removeAllListeners('error');
      const channel = accept();
      record.sockets.add(socket);
      socket.on('close', () => record.sockets.delete(socket));
      joinStreams(socket, channel);
    });
  }

  private markError(record: ForwardRecord, error: Error): void {
    record.active.state = 'error';
    record.active.error = error.message;
    this.changed();
  }

  private changed(): void {
    if (!this.closed) this.onChange(this.list());
  }
}
