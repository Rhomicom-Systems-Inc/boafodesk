import {
  activeForwardSchema,
  type ActiveForward,
  type EventChannel,
  type EventPayload,
  type ForwardSpec,
  type HostKeyMismatch,
  type RemoteEntry,
  type SecretStore,
  type SshConnectionState,
  type SshPrompt,
  type SshPromptAnswer,
  type TransferProgress,
} from '@boafodesk/contracts';
import { z } from 'zod';
import {
  listResultSchema,
  type ConnectPlan,
  type HostCall,
  type HostEvent,
  type HostReply,
  type HostRequest,
} from '../host/protocol';
import type { KnownHostsStore } from './known-hosts';
import type { HopInfo } from './plan';
import { ScrollbackBuffer } from './scrollback';

export const DEFAULT_SCROLLBACK_LIMIT = 256 * 1024;
/** How long a connection whose window closed waits for another window to attach. */
export const DETACHED_GRACE_MS = 10_000;
/** Ended connections whose target is remembered, so queued transfers can move to a new one. */
export const REMEMBERED_ENDED = 64;

export interface ManagerDeps {
  /** Sends a request to the remote-host process. */
  post(request: HostRequest): void;
  send<C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>): void;
  knownHosts: KnownHostsStore;
  secrets(): SecretStore | null;
  /** Called after a password or passphrase was saved for a profile. */
  onSecretSaved(profileId: string, kind: SecretKind): Promise<void>;
  newId(): string;
  /** Called after a connection ended for any reason, including a remote-host crash. */
  onClosed?(id: string): void;
  detachGraceMs?: number;
  scrollbackLimit?: number;
}

type SecretKind = 'password' | 'passphrase';

interface PendingPrompt {
  readonly promptId: string;
  readonly prompt: SshPrompt;
  readonly hostRequestId: string;
  readonly hopIndex: number;
  readonly hostKey?: { keyType: string; key: Uint8Array };
}

interface ConnectionRecord {
  readonly id: string;
  windowId: number | null;
  state: SshConnectionState;
  readonly scrollback: ScrollbackBuffer;
  readonly hops: readonly HopInfo[];
  /** False for a connection without a shell (SFTP only). */
  readonly shell: boolean;
  /** Prompts in arrival order; the first is the one shown. */
  readonly prompts: PendingPrompt[];
  forwards: ActiveForward[];
  /** True once main refused a host key and already reported why. */
  refused: boolean;
  /** Secrets the user asked to save, kept until remote-host confirms they worked. */
  readonly pendingSaves: Map<string, { profileId: string; kind: SecretKind; value: string }>;
  /** Type and base64 of the target hop's host key, once main accepted it. */
  targetKey: string | null;
}

/** Who a connection talks to: the target hop and the host key main accepted for it. */
interface TargetIdentity {
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly key: string;
}

/** What main keeps about an ended connection, for a later rebind. */
interface EndedConnection {
  readonly identity: TargetIdentity;
  /** The window the connection was attached to when it ended, if any. */
  readonly windowId: number | null;
}

function sameIdentity(a: TargetIdentity, b: TargetIdentity): boolean {
  return a.host === b.host && a.port === b.port && a.username === b.username && a.key === b.key;
}

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface TransferRecord {
  readonly connectionId: string;
  readonly windowId: number;
  readonly direction: TransferProgress['direction'];
}

export interface AttachResult {
  scrollback: string;
  state: SshConnectionState;
  pendingPrompt: { promptId: string; prompt: SshPrompt } | null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Main's side of SSH connections, without Electron: which window each
 * connection talks to, its scrollback, prompts waiting for the user, host key
 * decisions and calls into remote-host.
 */
export class ConnectionManager {
  private readonly connections = new Map<string, ConnectionRecord>();
  private readonly calls = new Map<string, PendingCall>();
  private readonly transfers = new Map<string, TransferRecord>();
  /** Targets of recently ended connections, oldest first. */
  private readonly ended = new Map<string, EndedConnection>();

  constructor(private readonly deps: ManagerDeps) {}

  /** Registers a connection for `windowId` and starts it in remote-host. */
  open(plan: ConnectPlan, hops: readonly HopInfo[], windowId: number): string {
    const id = this.deps.newId();
    const record: ConnectionRecord = {
      id,
      windowId,
      state: 'connecting',
      scrollback: new ScrollbackBuffer(this.deps.scrollbackLimit ?? DEFAULT_SCROLLBACK_LIMIT),
      hops,
      shell: plan.shell,
      prompts: [],
      forwards: [],
      refused: false,
      pendingSaves: new Map(),
      targetKey: null,
    };
    this.connections.set(id, record);
    // Started after the caller returns the id, so the renderer knows it before events arrive.
    setImmediate(() => {
      if (!this.connections.has(id)) return;
      try {
        this.deps.post({ type: 'connect', id, plan });
      } catch (error) {
        this.connections.delete(id);
        this.toWindow(record, 'ssh:status', {
          connectionId: id,
          state: 'error',
          message: describe(error),
        });
        this.deps.onClosed?.(id);
      }
    });
    return id;
  }

  has(id: string): boolean {
    return this.connections.has(id);
  }

  /** "user@host:port" of the target hop of a live connection, or null. */
  label(id: string): string | null {
    const hops = this.connections.get(id)?.hops;
    return hops?.[hops.length - 1]?.label ?? null;
  }

  /**
   * True when `closedId` ended, `liveId` is ready (authenticated), both
   * reached the same target hop with the same verified host key, and
   * `windowId` owned `closedId` when it ended and owns `liveId` now.
   */
  sameTarget(closedId: string, liveId: string, windowId: number): boolean {
    if (closedId === liveId || this.connections.has(closedId)) return false;
    const before = this.ended.get(closedId);
    const record = this.connections.get(liveId);
    if (!before || !record || record.state !== 'ready') return false;
    if (before.windowId !== windowId || record.windowId !== windowId) return false;
    const now = this.identity(record);
    return now !== null && sameIdentity(before.identity, now);
  }

  private identity(record: ConnectionRecord): TargetIdentity | null {
    const hop = record.hops[record.hops.length - 1];
    if (!hop || record.targetKey === null) return null;
    return { host: hop.host, port: hop.port, username: hop.username, key: record.targetKey };
  }

  /** Remembers the accepted host key when it belongs to the target hop. */
  private keyAccepted(
    record: ConnectionRecord,
    hopIndex: number,
    keyType: string,
    key: Uint8Array,
  ): void {
    if (hopIndex !== record.hops.length - 1) return;
    record.targetKey = `${keyType} ${Buffer.from(key).toString('base64')}`;
  }

  private remember(record: ConnectionRecord): void {
    const identity = this.identity(record);
    if (!identity) return;
    this.ended.set(record.id, { identity, windowId: record.windowId });
    while (this.ended.size > REMEMBERED_ENDED) {
      const oldest = this.ended.keys().next().value;
      if (oldest === undefined) break;
      this.ended.delete(oldest);
    }
  }

  /** True if the connection exists, is authenticated and `windowId` owns it. */
  readyFor(id: string, windowId: number): boolean {
    const record = this.connections.get(id);
    return record !== undefined && record.state === 'ready' && record.windowId === windowId;
  }

  /** Moves a connection to `windowId` without the attach details. False if it is gone. */
  adopt(id: string, windowId: number): boolean {
    const record = this.connections.get(id);
    if (!record) return false;
    record.windowId = windowId;
    return true;
  }

  /** Ends a connection whichever window owns it. Used by other packages that opened it. */
  close(id: string): void {
    if (!this.connections.has(id)) return;
    this.deps.post({ type: 'disconnect', id });
  }

  attach(id: string, windowId: number): AttachResult | null {
    const record = this.connections.get(id);
    if (!record) return null;
    record.windowId = windowId;
    const head = record.prompts[0];
    return {
      scrollback: record.scrollback.snapshot(),
      state: record.state,
      pendingPrompt: head ? { promptId: head.promptId, prompt: head.prompt } : null,
    };
  }

  private requireAttached(id: string, windowId: number): ConnectionRecord {
    const record = this.connections.get(id);
    if (!record) throw new Error('Unknown SSH connection');
    if (record.windowId !== windowId)
      throw new Error('SSH connection is attached to another window');
    return record;
  }

  private require(id: string): ConnectionRecord {
    const record = this.connections.get(id);
    if (!record) throw new Error('Unknown SSH connection');
    return record;
  }

  write(id: string, data: string, windowId: number): void {
    if (!this.requireAttached(id, windowId).shell) return;
    this.deps.post({ type: 'write', id, data });
  }

  resize(id: string, cols: number, rows: number, windowId: number): void {
    if (!this.requireAttached(id, windowId).shell) return;
    this.deps.post({ type: 'resize', id, cols, rows });
  }

  disconnect(id: string, windowId: number): void {
    this.requireAttached(id, windowId);
    this.deps.post({ type: 'disconnect', id });
  }

  /** Detaches every connection shown in a closed window and ends those not picked up in time. */
  detachWindow(windowId: number): string[] {
    const ids: string[] = [];
    for (const record of this.connections.values()) {
      if (record.windowId === windowId) {
        record.windowId = null;
        ids.push(record.id);
      }
    }
    if (ids.length > 0) {
      setTimeout(() => {
        for (const id of ids) {
          if (this.connections.get(id)?.windowId === null)
            this.deps.post({ type: 'disconnect', id });
        }
      }, this.deps.detachGraceMs ?? DETACHED_GRACE_MS).unref();
    }
    return ids;
  }

  async answer(
    id: string,
    promptId: string,
    answer: SshPromptAnswer,
    windowId: number,
  ): Promise<void> {
    const record = this.requireAttached(id, windowId);
    const head = record.prompts[0];
    if (!head || head.promptId !== promptId) throw new Error('This prompt is no longer open');
    const kind = head.prompt.kind;
    const fits =
      answer.kind === 'cancel' ||
      (answer.kind === 'secret' && (kind === 'password' || kind === 'passphrase')) ||
      (answer.kind === 'answers' && kind === 'keyboard-interactive') ||
      (answer.kind === 'host-key' && kind === 'host-key-unknown');
    if (!fits) throw new Error('The answer does not fit the prompt');
    record.prompts.shift();

    let reply: HostReply;
    if (answer.kind === 'cancel') {
      reply = { kind: 'cancel' };
    } else if (answer.kind === 'secret') {
      const profileId = record.hops[head.hopIndex]?.profileId;
      if (answer.save && profileId && (kind === 'password' || kind === 'passphrase')) {
        record.pendingSaves.set(head.hostRequestId, { profileId, kind, value: answer.value });
      }
      reply = { kind: 'secret', value: answer.value };
    } else if (answer.kind === 'answers') {
      reply = { kind: 'answers', values: answer.values };
    } else {
      reply = { kind: 'hostKey', accept: answer.accept };
      const hop = record.hops[head.hopIndex];
      if (answer.accept && hop && head.hostKey) {
        try {
          await this.deps.knownHosts.accept(
            hop.host,
            hop.port,
            head.hostKey.keyType,
            head.hostKey.key,
          );
        } catch (error) {
          reply = { kind: 'hostKey', accept: false };
          this.refuse(record, hop.label, `Cannot save the host key: ${describe(error)}`);
        }
        if (reply.kind === 'hostKey' && reply.accept) {
          this.keyAccepted(record, head.hopIndex, head.hostKey.keyType, head.hostKey.key);
        }
      }
    }
    this.deps.post({ type: 'reply', requestId: head.hostRequestId, reply });
    this.showHeadPrompt(record);
  }

  async call(id: string, call: HostCall): Promise<unknown> {
    this.require(id);
    const requestId = this.deps.newId();
    return new Promise((resolve, reject) => {
      this.calls.set(requestId, { resolve, reject });
      this.deps.post({ type: 'call', id, requestId, call });
    });
  }

  async startForward(id: string, spec: ForwardSpec): Promise<ActiveForward> {
    const value = await this.call(id, { op: 'forwardStart', forwardId: this.deps.newId(), spec });
    return activeForwardSchema.parse(value);
  }

  async stopForward(id: string, forwardId: string): Promise<void> {
    await this.call(id, { op: 'forwardStop', forwardId });
  }

  listForwards(id: string): ActiveForward[] {
    return [...this.require(id).forwards];
  }

  async realpath(id: string, path: string): Promise<{ path: string }> {
    return z.object({ path: z.string() }).parse(await this.call(id, { op: 'realpath', path }));
  }

  async list(id: string, path: string): Promise<{ path: string; entries: RemoteEntry[] }> {
    return listResultSchema.parse(await this.call(id, { op: 'list', path }));
  }

  async startTransfer(
    id: string,
    windowId: number,
    call:
      | { op: 'upload'; localPaths: string[]; remoteDir: string }
      | { op: 'download'; remotePaths: string[]; localDir: string },
  ): Promise<string> {
    this.require(id);
    const transferId = this.deps.newId();
    const direction = call.op;
    this.transfers.set(transferId, { connectionId: id, windowId, direction });
    try {
      await this.call(id, { ...call, transferId });
    } catch (error) {
      this.transfers.delete(transferId);
      throw error;
    }
    return transferId;
  }

  /** Cancels a transfer started from `windowId`. Unknown or finished transfers are ignored. */
  cancelTransfer(transferId: string, windowId: number): void {
    const transfer = this.transfers.get(transferId);
    if (!transfer) return;
    if (transfer.windowId !== windowId) throw new Error('The transfer belongs to another window');
    this.deps.post({ type: 'cancelTransfer', transferId });
  }

  onHostEvent(event: HostEvent): void {
    switch (event.type) {
      case 'result': {
        const pending = this.calls.get(event.requestId);
        this.calls.delete(event.requestId);
        if (!pending) return;
        if (event.ok) pending.resolve(event.value);
        else pending.reject(new Error(event.error));
        return;
      }
      case 'progress': {
        const transfer = this.transfers.get(event.progress.transferId);
        if (!transfer) return;
        if (event.progress.state !== 'running') this.transfers.delete(event.progress.transferId);
        this.deps.send(transfer.windowId, 'sftp:progress', event.progress);
        return;
      }
      case 'transfer':
      case 'vnc':
        // Handled by the RemoteHostAccess service, not by connections.
        return;
      default:
        break;
    }
    const record = this.connections.get(event.id);
    if (!record) {
      // A question for a connection main no longer tracks must not wait forever.
      if (event.type === 'hostKey') {
        this.deps.post({
          type: 'reply',
          requestId: event.requestId,
          reply: { kind: 'hostKey', accept: false },
        });
      } else if (event.type === 'ask') {
        this.deps.post({ type: 'reply', requestId: event.requestId, reply: { kind: 'cancel' } });
      }
      return;
    }
    switch (event.type) {
      case 'status':
        if (record.refused) return;
        record.state = event.state;
        this.toWindow(record, 'ssh:status', {
          connectionId: record.id,
          state: event.state,
          ...(event.hop !== undefined ? { hop: event.hop } : {}),
          ...(event.message !== undefined ? { message: event.message } : {}),
        });
        return;
      case 'data':
        record.scrollback.append(event.data);
        this.toWindow(record, 'ssh:data', { connectionId: record.id, data: event.data });
        return;
      case 'hostKey':
        this.checkHostKey(record, event);
        return;
      case 'ask':
        this.enqueueQuestion(record, event);
        return;
      case 'secretOk':
        void this.saveSecret(record, event.requestId);
        return;
      case 'forwards':
        record.forwards = event.forwards;
        this.toWindow(record, 'ssh:forwards', {
          connectionId: record.id,
          forwards: event.forwards,
        });
        return;
      case 'closed':
        this.connections.delete(record.id);
        this.remember(record);
        if (!record.refused) {
          this.toWindow(record, 'ssh:status', {
            connectionId: record.id,
            state: event.error !== undefined ? 'error' : 'closed',
            ...(event.error !== undefined ? { message: event.error } : {}),
          });
        }
        this.deps.onClosed?.(record.id);
        return;
    }
  }

  /** remote-host stopped without being asked: every connection and call is gone. */
  onHostCrash(): void {
    const error = 'The SSH process stopped unexpectedly';
    for (const record of this.connections.values()) {
      this.toWindow(record, 'ssh:status', {
        connectionId: record.id,
        state: 'error',
        message: error,
      });
    }
    const ended = [...this.connections.keys()];
    this.connections.clear();
    for (const id of ended) this.deps.onClosed?.(id);
    for (const pending of this.calls.values()) pending.reject(new Error(error));
    this.calls.clear();
    for (const [transferId, transfer] of this.transfers) {
      this.deps.send(transfer.windowId, 'sftp:progress', {
        transferId,
        connectionId: transfer.connectionId,
        direction: transfer.direction,
        file: '',
        filesDone: 0,
        filesTotal: 0,
        bytesDone: 0,
        bytesTotal: 0,
        state: 'error',
        error,
      });
    }
    this.transfers.clear();
  }

  private toWindow<C extends EventChannel>(
    record: ConnectionRecord,
    channel: C,
    payload: EventPayload<C>,
  ): void {
    if (record.windowId !== null) this.deps.send(record.windowId, channel, payload);
  }

  private canSave(record: ConnectionRecord, hopIndex: number): boolean {
    const secrets = this.deps.secrets();
    return (
      record.hops[hopIndex]?.profileId !== undefined && secrets !== null && secrets.available()
    );
  }

  private enqueue(record: ConnectionRecord, prompt: Omit<PendingPrompt, 'promptId'>): void {
    record.prompts.push({ ...prompt, promptId: this.deps.newId() });
    if (record.prompts.length === 1) this.showHeadPrompt(record);
  }

  private showHeadPrompt(record: ConnectionRecord): void {
    const head = record.prompts[0];
    if (!head) return;
    this.toWindow(record, 'ssh:prompt', {
      connectionId: record.id,
      promptId: head.promptId,
      prompt: head.prompt,
    });
  }

  private enqueueQuestion(
    record: ConnectionRecord,
    event: Extract<HostEvent, { type: 'ask' }>,
  ): void {
    const hop = record.hops[event.hopIndex]?.label ?? '';
    const question = event.question;
    let prompt: SshPrompt;
    if (question.kind === 'password') {
      prompt = {
        kind: 'password',
        hop,
        canSave: this.canSave(record, event.hopIndex),
        retry: question.retry === true,
      };
    } else if (question.kind === 'passphrase') {
      prompt = {
        kind: 'passphrase',
        hop,
        keyPath: question.keyPath,
        canSave: this.canSave(record, event.hopIndex),
      };
    } else {
      prompt = {
        kind: 'keyboard-interactive',
        hop,
        name: question.name,
        instructions: question.instructions,
        questions: question.questions,
      };
    }
    this.enqueue(record, { prompt, hostRequestId: event.requestId, hopIndex: event.hopIndex });
  }

  private refuse(
    record: ConnectionRecord,
    hop: string,
    message: string,
    mismatch?: Omit<HostKeyMismatch, 'hop'>,
  ): void {
    record.refused = true;
    record.state = 'error';
    this.toWindow(record, 'ssh:status', {
      connectionId: record.id,
      state: 'error',
      hop,
      message,
      ...(mismatch ? { hostKeyMismatch: { ...mismatch, hop } } : {}),
    });
  }

  private checkHostKey(
    record: ConnectionRecord,
    event: Extract<HostEvent, { type: 'hostKey' }>,
  ): void {
    const reply = (accept: boolean): void =>
      this.deps.post({
        type: 'reply',
        requestId: event.requestId,
        reply: { kind: 'hostKey', accept },
      });
    const hop = record.hops[event.hopIndex];
    if (!hop) {
      reply(false);
      return;
    }
    let verdict;
    try {
      verdict = this.deps.knownHosts.check(
        hop.host,
        hop.port,
        event.keyType,
        event.key,
        hop.knownHostsFiles,
      );
    } catch (error) {
      // Never accept a key that could not be checked.
      this.refuse(
        record,
        hop.label,
        `Cannot check the host key of ${hop.label}: ${describe(error)}`,
      );
      reply(false);
      return;
    }
    if (verdict.result === 'match') {
      this.keyAccepted(record, event.hopIndex, event.keyType, event.key);
      reply(true);
      return;
    }
    if (verdict.result === 'refused') {
      const { mismatch } = verdict;
      const what = mismatch.reason === 'revoked' ? 'is revoked' : 'has changed';
      this.refuse(
        record,
        hop.label,
        `The host key of ${hop.label} ${what} (${mismatch.file}, line ${mismatch.line}). The connection was refused.`,
        mismatch,
      );
      reply(false);
      return;
    }
    this.enqueue(record, {
      prompt: {
        kind: 'host-key-unknown',
        hop: hop.label,
        keyType: event.keyType,
        fingerprint: verdict.fingerprint,
      },
      hostRequestId: event.requestId,
      hopIndex: event.hopIndex,
      hostKey: { keyType: event.keyType, key: event.key },
    });
  }

  private async saveSecret(record: ConnectionRecord, requestId: string): Promise<void> {
    const pending = record.pendingSaves.get(requestId);
    record.pendingSaves.delete(requestId);
    if (!pending) return;
    const secrets = this.deps.secrets();
    const what = pending.kind === 'password' ? 'password' : 'passphrase';
    try {
      if (!secrets || !secrets.available()) throw new Error('the vault is locked');
      await secrets.set(`ssh:${pending.profileId}:${pending.kind}`, pending.value);
      await this.deps.onSecretSaved(pending.profileId, pending.kind);
    } catch (error) {
      this.toWindow(record, 'ssh:status', {
        connectionId: record.id,
        state: record.state,
        message: `Could not save the ${what}: ${describe(error)}`,
      });
    }
  }
}
