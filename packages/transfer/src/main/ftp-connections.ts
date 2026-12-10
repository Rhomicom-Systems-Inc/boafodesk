import {
  UserFacingError,
  type EventChannel,
  type EventPayload,
  type FtpPrompt,
  type FtpPromptAnswer,
  type FtpSecurity,
  type FtpTarget,
  type SecretStore,
  type SshConnectionState,
  type TransferSite,
} from '@boafodesk/contracts';
import type { EngineNotice } from './engine-link';
import { decideCertificate, serverKey, type CertificateStore } from './certificates';
import type { FtpPlan, EngineRequest } from '../engine/protocol';

/** How long a connection whose window closed waits for another window to attach. */
export const DETACHED_GRACE_MS = 10_000;
/** Password attempts per connection, counting a saved password. */
export const MAX_PASSWORD_ATTEMPTS = 3;
/** What anonymous logins send as the password, as RFC 1635 suggests. */
const ANONYMOUS_PASSWORD = 'anonymous@';

export const sitePasswordKey = (siteId: string): string => `transfer:${siteId}:password`;

export interface FtpManagerDeps {
  post(request: EngineRequest): void;
  certificateReply(requestId: string, accept: boolean): void;
  send<C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>): void;
  getSite(id: string): Promise<TransferSite | null>;
  certificates: CertificateStore;
  /** The SecretStore when it can be used now. */
  secrets(): SecretStore | null;
  /** Called after a typed password was saved for a site. */
  passwordSaved(siteId: string): Promise<void>;
  /** The transfer.maxConnectionsPerServer setting. */
  maxConnections(): number;
  /** Called once a connection is gone, for any reason. */
  closed(connectionId: string): void;
  newId(): string;
  detachGraceMs?: number;
}

interface PendingPrompt {
  readonly promptId: string;
  readonly prompt: FtpPrompt;
  settle(answer: FtpPromptAnswer): void;
}

interface FtpConnection {
  readonly id: string;
  readonly title: string;
  readonly host: string;
  readonly port: number;
  readonly security: FtpSecurity;
  readonly username: string;
  readonly anonymous: boolean;
  /** "user@host:port (FTP)" for the queue and the password prompt. */
  readonly server: string;
  readonly maxConnections: number;
  readonly siteId: string | null;
  windowId: number | null;
  state: SshConnectionState;
  /** ftpConnect messages sent so far. */
  attempts: number;
  pending: PendingPrompt | null;
  /** A password the user typed and asked to save, kept until the server accepted it. */
  toSave: string | null;
}

export interface FtpAttachResult {
  state: SshConnectionState;
  title: string;
  pendingPrompt: { promptId: string; prompt: FtpPrompt } | null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hostPort(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

export const defaultFtpPort = (security: FtpSecurity): number =>
  security === 'implicit' ? 990 : 21;

/**
 * Main's side of FTP connections: which window each belongs to, the password
 * and certificate questions, and what reaches the engine. Passwords stay in
 * main and the engine, never in a renderer.
 */
export class FtpConnections {
  private readonly connections = new Map<string, FtpConnection>();

  constructor(private readonly deps: FtpManagerDeps) {}

  has(id: string): boolean {
    return this.connections.has(id);
  }

  /** The queue label of a connection, or null if it is unknown. */
  server(id: string): string | null {
    return this.connections.get(id)?.server ?? null;
  }

  /** Registers a connection for `windowId` and starts it once the caller has the id. */
  async open(
    target: FtpTarget,
    windowId: number,
  ): Promise<{ connectionId: string; title: string }> {
    const connection = await this.resolve(target, windowId);
    this.connections.set(connection.id, connection);
    setImmediate(() => {
      this.start(connection).catch((error: unknown) =>
        this.finish(connection, 'error', describe(error)),
      );
    });
    return { connectionId: connection.id, title: connection.title };
  }

  private async resolve(target: FtpTarget, windowId: number): Promise<FtpConnection> {
    let site: TransferSite | null = null;
    let host: string;
    let security: FtpSecurity;
    let username: string | undefined;
    let port: number | undefined;
    if ('siteId' in target) {
      site = await this.deps.getSite(target.siteId);
      if (!site) throw new UserFacingError('This FTP site no longer exists.');
      ({ host, security, username, port } = site);
    } else {
      ({ host, security, username, port } = target);
    }
    const resolvedPort = port ?? defaultFtpPort(security);
    const anonymous = username === undefined || username === '' || username === 'anonymous';
    const user = anonymous ? 'anonymous' : (username ?? 'anonymous');
    const where = hostPort(host, resolvedPort);
    return {
      id: this.deps.newId(),
      title: site?.name ?? (anonymous ? where : `${user}@${where}`),
      host,
      port: resolvedPort,
      security,
      username: user,
      anonymous,
      server: `${user}@${where} (${security === 'none' ? 'FTP' : 'FTPS'})`,
      maxConnections: site?.maxConnections ?? this.deps.maxConnections(),
      siteId: site?.id ?? null,
      windowId,
      state: 'connecting',
      attempts: 0,
      pending: null,
      toSave: null,
    };
  }

  private alive(connection: FtpConnection): boolean {
    return this.connections.get(connection.id) === connection;
  }

  private async start(connection: FtpConnection): Promise<void> {
    if (connection.anonymous) {
      // A saved site may still hold a password for its anonymous login.
      const saved = await this.savedPassword(connection);
      this.attempt(connection, saved ?? ANONYMOUS_PASSWORD);
      return;
    }
    const saved = await this.savedPassword(connection);
    if (!this.alive(connection)) return;
    if (saved !== null) this.attempt(connection, saved);
    else await this.askPassword(connection);
  }

  private async savedPassword(connection: FtpConnection): Promise<string | null> {
    if (connection.siteId === null) return null;
    const secrets = this.deps.secrets();
    if (!secrets) return null;
    return secrets.get(sitePasswordKey(connection.siteId));
  }

  private canSave(connection: FtpConnection): boolean {
    return connection.siteId !== null && this.deps.secrets() !== null;
  }

  /** `reason` says why the password is asked again, such as the server refusing the last one. */
  private async askPassword(connection: FtpConnection, reason?: string): Promise<void> {
    this.setState(connection, 'authenticating', reason);
    const answer = await this.ask(connection, {
      kind: 'password',
      server: connection.server.replace(/ \(FTPS?\)$/, ''),
      canSave: this.canSave(connection),
    });
    if (!this.alive(connection)) return;
    if (answer.kind !== 'secret') {
      this.finish(connection, 'closed');
      return;
    }
    connection.toSave = answer.save && this.canSave(connection) ? answer.value : null;
    this.attempt(connection, answer.value);
  }

  private attempt(connection: FtpConnection, password: string): void {
    if (!this.alive(connection)) return;
    connection.attempts += 1;
    const plan: FtpPlan = {
      host: connection.host,
      port: connection.port,
      security: connection.security,
      username: connection.username,
      password,
      server: connection.server,
      maxConnections: connection.maxConnections,
    };
    this.deps.post({ type: 'ftpConnect', connectionId: connection.id, plan });
  }

  private ask(connection: FtpConnection, prompt: FtpPrompt): Promise<FtpPromptAnswer> {
    return new Promise((settle) => {
      const promptId = this.deps.newId();
      connection.pending = { promptId, prompt, settle };
      if (connection.windowId !== null) {
        this.deps.send(connection.windowId, 'ftp:prompt', {
          connectionId: connection.id,
          promptId,
          prompt,
        });
      }
    });
  }

  private setState(connection: FtpConnection, state: SshConnectionState, message?: string): void {
    connection.state = state;
    if (connection.windowId === null) return;
    this.deps.send(connection.windowId, 'ftp:status', {
      connectionId: connection.id,
      state,
      ...(message !== undefined ? { message } : {}),
    });
  }

  /** Ends a connection in main and tells its window. Does not message the engine. */
  private finish(connection: FtpConnection, state: 'closed' | 'error', message?: string): void {
    if (!this.alive(connection)) return;
    this.connections.delete(connection.id);
    connection.toSave = null;
    const pending = connection.pending;
    connection.pending = null;
    pending?.settle({ kind: 'cancel' });
    this.setState(connection, state, message);
    this.deps.closed(connection.id);
  }

  answer(id: string, promptId: string, answer: FtpPromptAnswer, windowId: number): void {
    const connection = this.requireOwned(id, windowId);
    const pending = connection.pending;
    if (!pending || pending.promptId !== promptId) {
      throw new Error('This question was already answered');
    }
    const fits =
      answer.kind === 'cancel' ||
      (answer.kind === 'secret' && pending.prompt.kind === 'password') ||
      (answer.kind === 'certificate' && pending.prompt.kind === 'certificate');
    if (!fits) throw new Error('The answer does not fit the question');
    connection.pending = null;
    pending.settle(answer);
  }

  attach(id: string, windowId: number): FtpAttachResult | null {
    const connection = this.connections.get(id);
    if (!connection) return null;
    connection.windowId = windowId;
    const pending = connection.pending;
    return {
      state: connection.state,
      title: connection.title,
      pendingPrompt: pending ? { promptId: pending.promptId, prompt: pending.prompt } : null,
    };
  }

  private requireOwned(id: string, windowId: number): FtpConnection {
    const connection = this.connections.get(id);
    if (!connection) throw new Error('Unknown FTP connection');
    if (connection.windowId !== windowId) {
      throw new Error('FTP connection is attached to another window');
    }
    return connection;
  }

  disconnect(id: string, windowId: number): void {
    const connection = this.connections.get(id);
    if (!connection) return;
    this.requireOwned(id, windowId);
    this.end(connection);
  }

  private end(connection: FtpConnection): void {
    const started = connection.attempts > 0;
    this.finish(connection, 'closed');
    if (started) this.deps.post({ type: 'ftpDisconnect', connectionId: connection.id });
  }

  /** Detaches the connections of a closed window and ends those no other window picks up in time. */
  detachWindow(windowId: number): void {
    const detached: FtpConnection[] = [];
    for (const connection of this.connections.values()) {
      if (connection.windowId === windowId) {
        connection.windowId = null;
        detached.push(connection);
      }
    }
    if (detached.length === 0) return;
    setTimeout(() => {
      for (const connection of detached) {
        if (this.alive(connection) && connection.windowId === null) this.end(connection);
      }
    }, this.deps.detachGraceMs ?? DETACHED_GRACE_MS).unref();
  }

  /** The engine is gone and every FTP connection with it. */
  crashed(): void {
    for (const connection of [...this.connections.values()]) {
      this.finish(connection, 'error', 'The transfer process stopped unexpectedly');
    }
  }

  /** Handles ftpStatus, certificate and ftpClosed events. */
  notice(event: EngineNotice): void {
    switch (event.type) {
      case 'ftpStatus': {
        const connection = this.connections.get(event.connectionId);
        if (!connection) return;
        this.setState(connection, event.state, event.message);
        if (event.state === 'ready') this.saveTypedPassword(connection);
        return;
      }
      case 'certificate':
        this.onCertificate(event.requestId, event.connectionId, event.certificate).catch(
          (error: unknown) => {
            const connection = this.connections.get(event.connectionId);
            this.deps.certificateReply(event.requestId, false);
            if (connection) this.finish(connection, 'error', describe(error));
          },
        );
        return;
      case 'ftpClosed':
        this.onClosed(event.connectionId, event.reason, event.error);
        return;
      case 'queue':
        return;
    }
  }

  private saveTypedPassword(connection: FtpConnection): void {
    const value = connection.toSave;
    const siteId = connection.siteId;
    connection.toSave = null;
    if (value === null || siteId === null) return;
    const secrets = this.deps.secrets();
    if (!secrets) {
      this.setState(connection, 'ready', 'The password was not saved: the vault is locked');
      return;
    }
    secrets
      .set(sitePasswordKey(siteId), value)
      .then(() => this.deps.passwordSaved(siteId))
      .catch((error: unknown) => {
        if (this.alive(connection)) {
          this.setState(connection, 'ready', `The password was not saved: ${describe(error)}`);
        }
      });
  }

  private onClosed(
    id: string,
    reason: 'auth' | 'certificate' | 'network' | 'closed',
    error?: string,
  ): void {
    const connection = this.connections.get(id);
    if (!connection) return;
    connection.toSave = null;
    if (reason === 'auth' && !connection.anonymous && connection.attempts < MAX_PASSWORD_ATTEMPTS) {
      this.askPassword(connection, error ?? 'The server refused the user name or password').catch(
        (failure: unknown) => this.finish(connection, 'error', describe(failure)),
      );
      return;
    }
    if (reason === 'closed' && error === undefined) {
      this.finish(connection, 'closed');
      return;
    }
    const fallback =
      reason === 'auth'
        ? 'The server refused the user name or password'
        : reason === 'certificate'
          ? 'The server certificate was not accepted'
          : 'The connection was lost';
    this.finish(connection, 'error', error ?? fallback);
  }

  private async onCertificate(
    requestId: string,
    connectionId: string,
    certificate: Parameters<typeof decideCertificate>[1],
  ): Promise<void> {
    const connection = this.connections.get(connectionId);
    if (!connection) {
      this.deps.certificateReply(requestId, false);
      return;
    }
    const server = serverKey(connection.host, connection.port);
    const trusted = await this.deps.certificates.trusted(server);
    const decision = decideCertificate(server, certificate, trusted);
    if (decision.kind === 'accept') {
      this.deps.certificateReply(requestId, true);
      return;
    }
    const answer = await this.ask(connection, { kind: 'certificate', certificate: decision.info });
    if (!this.alive(connection)) return;
    const accept = answer.kind === 'certificate' && answer.accept;
    if (accept) await this.deps.certificates.accept(server, certificate.fingerprint);
    this.deps.certificateReply(requestId, accept);
  }
}
