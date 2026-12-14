import { readFile } from 'node:fs/promises';
import type { Duplex } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { ActiveForward, ForwardSpec, TransferProgress } from '@boafodesk/contracts';
import { Client, type ClientChannel, type SFTPWrapper } from 'ssh2';
import { HopAuthenticator } from './auth';
import { ForwardManager } from './forwards';
import { expandProxyCommand, startProxyCommand, type ProxyProcess } from './proxy-command';
import type { ConnectPlan, HopPlan, HostEvent, HostReply, Question } from './protocol';
import { ProgressReporter, SftpService, TransferCancelled } from './sftp';
import { SftpFs } from './sftp-fs';

/** Time allowed to reach a server and agree on keys, not counting time spent waiting for the user. */
const HANDSHAKE_TIMEOUT_MS = 30_000;
const KEEPALIVE_COUNT_MAX = 3;

/** What a connection needs from the process around it. */
export interface ConnectionHost {
  emit(event: HostEvent): void;
  /** Sends a question to main and resolves with its reply. */
  request(
    event:
      | { type: 'hostKey'; hopIndex: number; keyType: string; key: Uint8Array<ArrayBuffer> }
      | { type: 'ask'; hopIndex: number; question: Question },
  ): { requestId: string; reply: Promise<HostReply> };
}

/** The key type named at the start of an SSH public key blob. */
export function keyTypeOf(blob: Uint8Array): string {
  if (blob.length < 4) throw new Error('Host key is too short');
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const length = view.getUint32(0);
  if (length === 0 || length > 64 || blob.length < 4 + length)
    throw new Error('Host key is malformed');
  return Buffer.from(blob.subarray(4, 4 + length)).toString('latin1');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Non-fatal errors ssh2 emits while it keeps trying other auth methods. */
function isSoftError(error: Error & { level?: string }): boolean {
  if (error.level === 'agent') return true;
  return error.level === 'client-authentication' && error.message.startsWith('Error while signing');
}

/**
 * One SSH connection with its jump hosts, shell, forwards and SFTP session.
 * Electron-free: it talks to main only through `ConnectionHost`.
 */
export class Connection {
  private readonly clients: Client[] = [];
  private proxy: ProxyProcess | null = null;
  private shell: ClientChannel | null = null;
  private forwards: ForwardManager | null = null;
  private sftp: SftpService | null = null;
  /** The target hop once authenticated, for extra SFTP channels. */
  private target: Client | null = null;
  private readonly channels = new Set<SftpFs>();
  private readonly transfers = new Map<string, AbortController>();
  private ended = false;
  private cancelled = false;
  private hostKeyRefused: string | null = null;
  /** Key problems seen while authenticating, added to the failure message. */
  private readonly authNotices: string[] = [];

  constructor(
    readonly id: string,
    private readonly plan: ConnectPlan,
    private readonly host: ConnectionHost,
  ) {}

  async start(): Promise<void> {
    try {
      let sock: Duplex | undefined;
      for (const [index, hop] of this.plan.hops.entries()) {
        if (this.ended) return;
        this.status('connecting', hop.label);
        if (index === 0 && this.plan.proxyCommand) {
          const command = expandProxyCommand(
            this.plan.proxyCommand,
            hop.host,
            hop.port,
            hop.username,
          );
          this.proxy = startProxyCommand(command);
          sock = this.proxy.stream;
        } else if (index > 0) {
          const previous = this.clients[index - 1];
          if (!previous) throw new Error('Jump host is not connected');
          sock = await forwardOut(previous, hop.host, hop.port);
        }
        const client = await this.connectHop(index, hop, sock);
        this.clients.push(client);
      }
      const target = this.clients[this.clients.length - 1];
      if (!target || this.ended) return;
      if (this.plan.shell) {
        this.shell = await openShell(target, this.plan.cols, this.plan.rows);
        this.attachShell(this.shell);
      }
      this.target = target;
      this.forwards = new ForwardManager(target, (forwards) =>
        this.host.emit({ type: 'forwards', id: this.id, forwards }),
      );
      this.sftp = new SftpService(target);
      this.status('ready');
      if (!this.plan.shell) return;
      for (const { forwardId, spec } of this.plan.forwards) {
        await this.forwards.start(forwardId, spec);
      }
    } catch (error) {
      this.close(this.failureMessage(error));
    }
  }

  write(data: string): void {
    this.shell?.write(data);
  }

  resize(cols: number, rows: number): void {
    this.shell?.setWindow(rows, cols, 0, 0);
  }

  disconnect(): void {
    this.close();
  }

  startForward(forwardId: string, spec: ForwardSpec): Promise<ActiveForward> {
    return this.requireForwards().start(forwardId, spec);
  }

  stopForward(forwardId: string): Promise<void> {
    return this.requireForwards().stop(forwardId);
  }

  /** Opens a new SFTP channel of its own, for the transfer engine. */
  async openSftpFs(): Promise<SftpFs> {
    const client = this.target;
    if (!client || this.ended) throw new Error('The connection is not ready');
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
      client.sftp((error, channel) => (error ? reject(error) : resolve(channel))),
    );
    const fs = new SftpFs(sftp, client);
    if (this.ended) {
      await fs.close();
      throw new Error('The connection closed');
    }
    this.channels.add(fs);
    sftp.once('close', () => this.channels.delete(fs));
    return fs;
  }

  /** Opens a TCP stream to host:port from the target hop (forwardOut). No local port is bound. */
  async openTunnel(host: string, port: number): Promise<ClientChannel> {
    const target = this.target;
    if (!target || this.ended) throw new Error('The connection is not ready');
    const channel = await new Promise<ClientChannel>((resolve, reject) =>
      target.forwardOut('127.0.0.1', 0, host, port, (error, opened) =>
        error ? reject(new Error(`The SSH server cannot reach ${host}:${port}`)) : resolve(opened),
      ),
    );
    if (this.ended) {
      channel.destroy();
      throw new Error('The connection closed');
    }
    return channel;
  }

  requireSftp(): SftpService {
    if (!this.sftp || this.ended) throw new Error('The connection is not ready');
    return this.sftp;
  }

  /** Starts an upload or download; progress goes out as events. */
  startTransfer(
    transferId: string,
    direction: TransferProgress['direction'],
    run: (sftp: SftpService, reporter: ProgressReporter, signal: AbortSignal) => Promise<void>,
  ): void {
    const sftp = this.requireSftp();
    if (this.transfers.has(transferId)) throw new Error('Duplicate transfer id');
    const controller = new AbortController();
    this.transfers.set(transferId, controller);
    const reporter = new ProgressReporter(
      { transferId, connectionId: this.id, direction },
      (progress) => this.host.emit({ type: 'progress', id: this.id, progress }),
    );
    run(sftp, reporter, controller.signal)
      .then(
        () => reporter.finish('done'),
        (error: unknown) => {
          if (controller.signal.aborted || error instanceof TransferCancelled) {
            reporter.finish('cancelled');
          } else {
            reporter.finish('error', describe(error));
          }
        },
      )
      .finally(() => this.transfers.delete(transferId));
  }

  cancelTransfer(transferId: string): boolean {
    const controller = this.transfers.get(transferId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  private requireForwards(): ForwardManager {
    if (!this.forwards || this.ended) throw new Error('The connection is not ready');
    return this.forwards;
  }

  private status(
    state: 'connecting' | 'authenticating' | 'ready',
    hop?: string,
    message?: string,
  ): void {
    if (this.ended) return;
    this.host.emit({
      type: 'status',
      id: this.id,
      state,
      ...(hop !== undefined ? { hop } : {}),
      ...(message !== undefined ? { message } : {}),
    });
  }

  private failureMessage(error: unknown): string {
    if (this.cancelled) return 'Cancelled';
    if (this.hostKeyRefused) return this.hostKeyRefused;
    let text = describe(error);
    const stderr = this.proxy?.stderr();
    if (stderr) text += `\nProxyCommand: ${stderr}`;
    if (this.authNotices.length > 0) text += `\n${this.authNotices.join('\n')}`;
    return text;
  }

  private connectHop(index: number, hop: HopPlan, sock: Duplex | undefined): Promise<Client> {
    const client = new Client();
    let checked = false;
    let timer: NodeJS.Timeout | null = null;
    const auth = new HopAuthenticator(hop, {
      ask: async (question) => {
        const { requestId, reply } = this.host.request({ type: 'ask', hopIndex: index, question });
        return { requestId, reply: await reply };
      },
      secretOk: (requestId) => this.host.emit({ type: 'secretOk', id: this.id, requestId }),
      readFile: (path) => readFile(path),
      notice: (message) => {
        this.authNotices.push(message);
        this.status('authenticating', hop.label, message);
      },
      hostKeyChecked: () => checked,
    });

    return new Promise<Client>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error): void => {
        if (timer) clearTimeout(timer);
        if (settled) return;
        settled = true;
        client.destroy();
        reject(auth.failure && !auth.cancelled ? auth.failure : error);
      };
      const armTimer = (): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(
          () => fail(new Error(`Timed out connecting to ${hop.label}`)),
          HANDSHAKE_TIMEOUT_MS,
        );
      };

      // SFTP sends many small request packets. With Nagle's algorithm on, each one can
      // wait for a delayed ACK (about 40 ms on Linux), which makes transfers crawl.
      client.on('connect', () => client.setNoDelay(true));
      client.on('handshake', () => {
        if (timer) clearTimeout(timer);
        timer = null;
        this.status('authenticating', hop.label);
      });
      client.on('ready', () => {
        if (timer) clearTimeout(timer);
        auth.succeeded();
        settled = true;
        client.on('close', () => this.close(`Connection to ${hop.label} closed`));
        resolve(client);
      });
      client.on('error', (error: Error & { level?: string }) => {
        if (auth.cancelled) this.cancelled = true;
        if (!settled) {
          if (!isSoftError(error)) fail(error);
          return;
        }
        this.close(describe(error));
      });
      client.on('close', () => {
        if (auth.cancelled) this.cancelled = true;
        if (!settled) fail(new Error(`Connection to ${hop.label} closed`));
      });

      armTimer();
      try {
        client.connect({
          host: hop.host,
          port: hop.port,
          username: hop.username,
          ...(sock ? { sock } : {}),
          readyTimeout: 0,
          keepaliveInterval: this.plan.keepaliveIntervalMs,
          keepaliveCountMax: KEEPALIVE_COUNT_MAX,
          authHandler: auth.handler,
          hostVerifier: (key: Buffer, verify: (valid: boolean) => void) => {
            // Waiting for the user's answer does not count against the handshake time.
            if (timer) clearTimeout(timer);
            timer = null;
            let keyType: string;
            try {
              keyType = keyTypeOf(key);
            } catch (error) {
              this.hostKeyRefused = describe(error);
              verify(false);
              return;
            }
            const { reply } = this.host.request({
              type: 'hostKey',
              hopIndex: index,
              keyType,
              key: new Uint8Array(key),
            });
            reply.then(
              (answer) => {
                if (answer.kind === 'hostKey' && answer.accept) {
                  checked = true;
                  if (!settled) armTimer();
                  verify(true);
                  return;
                }
                if (answer.kind === 'cancel') this.cancelled = true;
                this.hostKeyRefused ??= `The host key of ${hop.label} was not accepted`;
                verify(false);
              },
              (error: unknown) => {
                this.hostKeyRefused ??= describe(error);
                verify(false);
              },
            );
          },
        });
      } catch (error) {
        fail(error instanceof Error ? error : new Error(describe(error)));
      }
    });
  }

  private attachShell(shell: ClientChannel): void {
    const decoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    const send = (data: string): void => {
      if (data.length > 0) this.host.emit({ type: 'data', id: this.id, data });
    };
    shell.on('data', (chunk: Buffer) => send(decoder.write(chunk)));
    shell.stderr.on('data', (chunk: Buffer) => send(errDecoder.write(chunk)));
    shell.on('close', () => {
      send(decoder.end());
      send(errDecoder.end());
      this.close();
    });
  }

  /** Ends everything once and reports why. */
  close(error?: string): void {
    if (this.ended) return;
    this.ended = true;
    for (const controller of this.transfers.values()) controller.abort();
    this.forwards?.closeAll();
    this.sftp?.close();
    for (const channel of this.channels) void channel.close();
    this.channels.clear();
    this.shell?.close();
    for (const client of [...this.clients].reverse()) client.end();
    this.proxy?.kill();
    this.host.emit({ type: 'closed', id: this.id, ...(error !== undefined ? { error } : {}) });
  }
}

function forwardOut(client: Client, host: string, port: number): Promise<ClientChannel> {
  return new Promise((resolve, reject) =>
    client.forwardOut('127.0.0.1', 0, host, port, (error, channel) =>
      error
        ? reject(new Error(`Jump host cannot reach ${host}:${port}: ${error.message}`))
        : resolve(channel),
    ),
  );
}

function openShell(client: Client, cols: number, rows: number): Promise<ClientChannel> {
  return new Promise((resolve, reject) =>
    client.shell({ term: 'xterm-256color', cols, rows, width: 0, height: 0 }, (error, channel) =>
      error ? reject(error) : resolve(channel),
    ),
  );
}
