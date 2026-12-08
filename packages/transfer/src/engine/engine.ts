import { randomUUID } from 'node:crypto';
import type {
  CreateRemoteHostExtension,
  RemoteHostExtension,
  RemoteHostExtensionContext,
} from '@boafodesk/contracts';
import { runCall } from './calls';
import { CONNECTION_CLOSED, Connection } from './connection';
import { FtpFs, FtpOpenError } from './ftp/ftp-fs';
import {
  engineRequestSchema,
  type EngineEvent,
  type EngineRequest,
  type FtpPlan,
  type PeerCertificate,
} from './protocol';
import { Queue } from './queue';

/** shutdown() resolves within this time even if a session does not close cleanly. */
const SHUTDOWN_LIMIT_MS = 1500;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class TransferEngine implements RemoteHostExtension {
  private readonly connections = new Map<string, Connection>();
  /** Every id ever used for FTP, so a late request for an ended one is not taken for SFTP. */
  private readonly ftpIds = new Set<string>();
  /** SSH connections that closed, so a late use does not open a new session pool for them. */
  private readonly endedSsh = new Set<string>();
  private readonly prompts = new Map<
    string,
    { connectionId: string; resolve: (accept: boolean) => void }
  >();
  private readonly queue: Queue;
  private maxConnectionsPerServer = 2;
  private retries = 3;
  private stopped = false;

  constructor(private readonly context: RemoteHostExtensionContext) {
    this.queue = new Queue({
      emit: (event) => this.emit(event),
      connection: (id) => this.connection(id),
      retries: () => this.retries,
    });
  }

  private emit(event: EngineEvent): void {
    if (this.stopped) return;
    this.context.emit(event);
  }

  handle(message: unknown): void {
    const parsed = engineRequestSchema.safeParse(message);
    if (!parsed.success) {
      console.error('Ignoring a malformed transfer engine request:', parsed.error.issues);
      return;
    }
    if (this.stopped) return;
    this.dispatch(parsed.data);
  }

  private dispatch(request: EngineRequest): void {
    switch (request.type) {
      case 'configure':
        this.maxConnectionsPerServer = request.maxConnectionsPerServer;
        this.retries = request.retries;
        return;
      case 'ftpConnect':
        void this.ftpConnect(request.connectionId, request.plan);
        return;
      case 'certificateReply': {
        const prompt = this.prompts.get(request.requestId);
        this.prompts.delete(request.requestId);
        prompt?.resolve(request.accept);
        return;
      }
      case 'ftpDisconnect':
        this.endFtp(request.connectionId);
        return;
      case 'call': {
        const connection = this.connection(request.connectionId);
        const result = connection
          ? runCall(connection, request.call)
          : Promise.reject(new Error(CONNECTION_CLOSED));
        result.then(
          (value) =>
            this.emit({
              type: 'result',
              requestId: request.requestId,
              ok: true,
              value: value ?? null,
            }),
          (error: unknown) =>
            this.emit({
              type: 'result',
              requestId: request.requestId,
              ok: false,
              error: messageOf(error),
            }),
        );
        return;
      }
      case 'queueAdd': {
        const connection = this.connection(request.connectionId);
        if (!connection) {
          console.error('queueAdd for a connection that ended:', request.connectionId);
          return;
        }
        const server = connection.kind === 'ftp' ? connection.server : request.server;
        void this.queue.add(
          request.batchId,
          connection,
          server,
          request.direction,
          request.sources,
          request.targetDir,
        );
        return;
      }
      case 'queueControl':
        this.queue.control(request.action, request.jobIds);
        return;
      case 'queueSnapshot':
        this.queue.snapshot();
        return;
      case 'queueRebind':
        this.rebind(request.from, request.to);
        return;
    }
  }

  /** Moves the jobs of an SSH connection that ended to another SSH connection. */
  private rebind(from: string, to: string): void {
    if (from === to || this.ftpIds.has(from) || this.ftpIds.has(to)) {
      console.error('Ignoring a queue rebind that does not join two SSH connections');
      return;
    }
    // Jobs of a connection that is still open could be moving data on it.
    if (this.connections.has(from)) {
      console.error('Ignoring a queue rebind from a connection that is still open:', from);
      return;
    }
    // A connection this engine never saw ending has no jobs to move.
    if (!this.endedSsh.has(from)) return;
    const connection = this.connection(to);
    if (connection) this.queue.rebind(from, connection.id);
  }

  /** The connection for an id. SSH connections are picked up on first use. */
  private connection(id: string): Connection | null {
    const existing = this.connections.get(id);
    if (existing) return existing;
    if (this.ftpIds.has(id) || this.endedSsh.has(id) || this.stopped) return null;
    const connection = new Connection({
      id,
      kind: 'sftp',
      server: id,
      open: () => this.context.openSftp(id),
      limit: () => this.maxConnectionsPerServer,
    });
    this.connections.set(id, connection);
    return connection;
  }

  private askCertificate(connectionId: string, certificate: PeerCertificate): Promise<boolean> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      this.prompts.set(requestId, { connectionId, resolve });
      this.emit({ type: 'certificate', requestId, connectionId, certificate });
    });
  }

  private async ftpConnect(connectionId: string, plan: FtpPlan): Promise<void> {
    if (this.connections.has(connectionId)) this.endFtp(connectionId, false);
    this.ftpIds.add(connectionId);
    let accepted: string | null = null;
    const connection = new Connection({
      id: connectionId,
      kind: 'ftp',
      server: plan.server,
      // Later sessions must show the certificate accepted for the first one. No new prompt.
      open: () =>
        FtpFs.open({
          ...plan,
          checkCertificate: async (certificate) => {
            if (certificate.fingerprint === accepted) return true;
            throw new FtpOpenError(
              'The server presented a different certificate than the one accepted',
              'certificate',
            );
          },
        }),
      limit: () => plan.maxConnections,
    });
    this.connections.set(connectionId, connection);
    this.emit({ type: 'ftpStatus', connectionId, state: 'connecting' });
    try {
      const fs = await FtpFs.open({
        ...plan,
        checkCertificate: (certificate) => this.askCertificate(connectionId, certificate),
        onAuthenticating: () => {
          if (!connection.closed) {
            this.emit({ type: 'ftpStatus', connectionId, state: 'authenticating' });
          }
        },
      });
      if (connection.closed) {
        await fs.close();
        return;
      }
      accepted = fs.fingerprint;
      connection.adoptBrowse(fs);
      this.emit({ type: 'ftpStatus', connectionId, state: 'ready' });
    } catch (error) {
      // A disconnect while connecting already reported the end.
      if (connection.closed) return;
      this.connections.delete(connectionId);
      void connection.close();
      this.emit({
        type: 'ftpClosed',
        connectionId,
        error: messageOf(error),
        reason: error instanceof FtpOpenError ? error.reason : 'network',
      });
    }
  }

  private endFtp(connectionId: string, report = true): void {
    const connection = this.connections.get(connectionId);
    if (connection?.kind === 'sftp') return;
    this.connections.delete(connectionId);
    this.answerPrompts(connectionId);
    this.queue.endConnection(connectionId, 'cancelled');
    if (connection) void connection.close();
    if (report && connection) this.emit({ type: 'ftpClosed', connectionId, reason: 'closed' });
  }

  private answerPrompts(connectionId?: string): void {
    for (const [requestId, prompt] of this.prompts) {
      if (connectionId !== undefined && prompt.connectionId !== connectionId) continue;
      this.prompts.delete(requestId);
      prompt.resolve(false);
    }
  }

  connectionClosed(connectionId: string): void {
    const connection = this.connections.get(connectionId);
    if (connection?.kind === 'ftp') return;
    this.endedSsh.add(connectionId);
    this.connections.delete(connectionId);
    this.queue.endConnection(connectionId, 'error');
    if (connection) void connection.close();
  }

  async shutdown(): Promise<void> {
    if (this.stopped) return;
    this.queue.shutdown();
    this.answerPrompts();
    this.stopped = true;
    const closing = [...this.connections.values()].map((connection) => connection.close());
    this.connections.clear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(closing),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SHUTDOWN_LIMIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
}

export const createTransferEngine: CreateRemoteHostExtension = (context) =>
  new TransferEngine(context);
