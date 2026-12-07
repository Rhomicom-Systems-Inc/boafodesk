import { connect, createServer, type Server, type Socket } from 'node:net';

/**
 * A TCP proxy for tests that can cut every connection at once, as if the
 * network went away. Besides its main port it can open one-shot ports for
 * FTP data connections, so a cut reaches those too.
 */
export class TcpProxy {
  private readonly servers = new Set<Server>();
  private readonly sockets = new Set<Socket>();
  private refuseUntil = 0;
  private bytesPerSecond: number | null = null;
  /** Connections accepted, main port and data ports together. */
  accepted = 0;

  /** The main port. */
  port = 0;

  private constructor(private readonly host: string) {}

  /** Starts a proxy on 127.0.0.1 that forwards to `host:targetPort`. */
  static async start(targetPort: number, host = '127.0.0.1'): Promise<TcpProxy> {
    const proxy = new TcpProxy(host);
    proxy.port = await proxy.listen(targetPort, false);
    return proxy;
  }

  /** Opens a port that forwards its first connection to `targetPort` and then closes. */
  forwardOnce(targetPort: number): Promise<number> {
    return this.listen(targetPort, true);
  }

  /**
   * Destroys every open connection. New connections are refused (closed at
   * once) for `refuseMs` milliseconds.
   */
  cut(refuseMs = 0): void {
    this.refuseUntil = Date.now() + refuseMs;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  /** Limits each connection to about this many bytes per second in each direction. Null: no limit. */
  limitRate(bytesPerSecond: number | null): void {
    this.bytesPerSecond = bytesPerSecond;
  }

  async close(): Promise<void> {
    this.cut();
    const servers = [...this.servers];
    this.servers.clear();
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }

  private listen(targetPort: number, once: boolean): Promise<number> {
    const server = createServer();
    this.adopt(server, targetPort, once);
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
    });
  }

  private adopt(server: Server, targetPort: number, once: boolean): void {
    this.servers.add(server);
    server.on('connection', (client) => {
      this.accepted += 1;
      if (once) {
        server.close();
        this.servers.delete(server);
      }
      if (Date.now() < this.refuseUntil) {
        client.destroy();
        return;
      }
      const upstream = connect({ host: this.host, port: targetPort });
      this.pair(client, upstream);
    });
  }

  private pair(a: Socket, b: Socket): void {
    this.sockets.add(a);
    this.sockets.add(b);
    const fail = (): void => {
      a.destroy();
      b.destroy();
    };
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      from.on('error', fail);
      // A clean close is passed on as a clean end, so data still buffered on the other side arrives.
      from.on('end', () => to.end());
      from.on('close', () => {
        this.sockets.delete(from);
        to.end();
      });
      this.forward(from, to);
    }
  }

  private forward(from: Socket, to: Socket): void {
    let windowStart = Date.now();
    let windowBytes = 0;
    from.on('data', (chunk: Buffer) => {
      if (!to.write(chunk)) {
        from.pause();
        to.once('drain', () => from.resume());
      }
      const limit = this.bytesPerSecond;
      if (limit === null) return;
      const now = Date.now();
      if (now - windowStart >= 100) {
        windowStart = now;
        windowBytes = 0;
      }
      windowBytes += chunk.length;
      if (windowBytes >= limit / 10) {
        from.pause();
        setTimeout(() => from.resume(), Math.max(1, windowStart + 100 - now));
      }
    });
  }
}
