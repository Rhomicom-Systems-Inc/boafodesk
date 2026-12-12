import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  eventChannels,
  invokeChannels,
  portChannels,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainMessagePort,
  type MainRegistry,
  type MainServices,
  type RemoteHostAccess,
  type SecretStore,
  type SshProfile,
  type SshProfileWriter,
} from '@boafodesk/contracts';
import { bridgeRequestSchema, type BridgeRequest } from '../shared/host-protocol';
import type { PortPair } from './sessions';
import { registerVncMain, type VncMainDeps } from './vnc-main';

export class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();
  /** False acts like a locked vault. */
  unlocked = true;
  available(): boolean {
    return this.unlocked;
  }
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
  async deletePrefix(prefix: string): Promise<void> {
    for (const key of [...this.values.keys()]) if (key.startsWith(prefix)) this.values.delete(key);
  }
  seal(data: string): Uint8Array {
    return new TextEncoder().encode(data);
  }
  unseal(data: Uint8Array): string {
    return new TextDecoder().decode(data);
  }
}

export class FakePort implements MainMessagePort {
  closed = false;
  constructor(readonly name: string) {}
  close(): void {
    this.closed = true;
  }
}

export interface PostedVnc {
  request: BridgeRequest;
  ports: readonly MainMessagePort[];
}

/**
 * Stands in for the remote-host process and its VNC bridge. Requests pass
 * through the bridge request schema, as the real bridge checks them.
 */
export class FakeRemoteHost implements RemoteHostAccess {
  readonly posted: PostedVnc[] = [];
  /** "connectionId@windowId" pairs sshConnectionReady accepts. */
  readonly readySsh = new Set<string>();
  /** Connection ids adoptSshConnection refuses. */
  readonly goneSsh = new Set<string>();
  readonly adopted: string[] = [];
  /** "user@host:port" labels of live SSH connections. */
  readonly sshLabels = new Map<string, string>();
  readonly closedSsh: string[] = [];
  private readonly vncListeners = new Set<(event: unknown) => void>();
  private readonly crashListeners = new Set<() => void>();
  private readonly sshClosedListeners = new Set<(id: string) => void>();

  postTransfer(): void {}
  onTransferEvent(): () => void {
    return () => undefined;
  }
  onCrash(listener: () => void): () => void {
    this.crashListeners.add(listener);
    return () => this.crashListeners.delete(listener);
  }
  sshConnectionLabel(connectionId: string): string | null {
    return this.sshLabels.get(connectionId) ?? null;
  }
  onSshConnectionClosed(listener: (connectionId: string) => void): () => void {
    this.sshClosedListeners.add(listener);
    return () => this.sshClosedListeners.delete(listener);
  }
  sameSshTarget(): boolean {
    return false;
  }
  postVnc(message: unknown, ports: readonly MainMessagePort[] = []): void {
    this.posted.push({ request: bridgeRequestSchema.parse(message), ports });
  }
  onVncEvent(listener: (event: unknown) => void): () => void {
    this.vncListeners.add(listener);
    return () => this.vncListeners.delete(listener);
  }
  sshConnectionReady(connectionId: string, windowId: number): boolean {
    return this.readySsh.has(`${connectionId}@${windowId}`);
  }
  adoptSshConnection(connectionId: string, windowId: number): boolean {
    if (this.goneSsh.has(connectionId)) return false;
    this.adopted.push(`${connectionId}@${windowId}`);
    return true;
  }
  closeSshConnection(connectionId: string): void {
    this.closedSsh.push(connectionId);
  }

  /** Delivers a bridge event as the process would, unvalidated. */
  emit(event: unknown): void {
    for (const listener of [...this.vncListeners]) listener(event);
  }
  crash(): void {
    for (const listener of [...this.crashListeners]) listener();
  }
  sshClosed(id: string): void {
    for (const listener of [...this.sshClosedListeners]) listener(id);
  }

  ofOp<T extends BridgeRequest['op']>(op: T): Extract<BridgeRequest, { op: T }>[] {
    return this.posted
      .map((entry) => entry.request)
      .filter((request): request is Extract<BridgeRequest, { op: T }> => request.op === op);
  }
}

export interface SentEvent {
  windowId: number;
  channel: EventChannel;
  payload: unknown;
}

export interface SentPort {
  windowId: number;
  sessionId: string;
  port: MainMessagePort;
}

/** Runs the VNC main module against a fake registry, remote-host, vault and SSH profiles. */
export class Harness {
  readonly root = mkdtempSync(join(tmpdir(), 'kd-vnc-'));
  readonly userData = join(this.root, 'user-data');
  readonly secrets = new MemorySecretStore();
  readonly host = new FakeRemoteHost();
  readonly sshProfiles: SshProfile[] = [];
  readonly events: SentEvent[] = [];
  readonly ports: SentPort[] = [];
  readonly channels: { port1: FakePort; port2: FakePort }[] = [];
  readonly closeListeners: ((windowId: number) => void)[] = [];
  /** Window ids sendPort accepts. */
  readonly windows = new Set<number>([1, 2]);
  broadcasts = 0;
  /** The fake system clipboard. */
  clipboardText = '';
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private ids = 0;

  constructor(options: Partial<VncMainDeps> = {}) {
    const sshWriter: SshProfileWriter = {
      list: async () => this.sshProfiles,
      add: async () => ({ secretsSaved: 0 }),
    };
    const services: Partial<MainServices> = {
      secrets: this.secrets,
      remoteHost: this.host,
      sshProfiles: sshWriter,
    };
    const registry: MainRegistry = {
      handle: (channel, handler) => {
        this.handlers.set(channel, handler as never);
      },
      send: (windowId, channel, payload) => {
        this.events.push({ windowId, channel, payload: eventChannels[channel].parse(payload) });
      },
      sendPort: (windowId, channel, payload, port) => {
        const parsed = portChannels[channel].parse(payload);
        if (!this.windows.has(windowId)) {
          port.close();
          return false;
        }
        this.ports.push({ windowId, sessionId: parsed.sessionId, port });
        return true;
      },
      registerSetting: () => undefined,
      registerMigrations: () => undefined,
      onReady: () => undefined,
      onShutdown: () => undefined,
      provide: () => undefined,
      service: (name) => {
        const found = services[name];
        if (!found) throw new Error(`No module provides the service: ${name}`);
        return found as never;
      },
    };
    registerVncMain(registry, {
      userData: this.userData,
      broadcastProfilesChanged: () => {
        this.broadcasts += 1;
      },
      onWindowClosed: (listener) => this.closeListeners.push(listener),
      createChannel: (): PortPair => {
        const n = this.channels.length + 1;
        const pair = { port1: new FakePort(`${n}a`), port2: new FakePort(`${n}b`) };
        this.channels.push(pair);
        return pair;
      },
      newId: () => `id-${(this.ids += 1)}`,
      clipboard: {
        readText: async () => this.clipboardText,
        writeText: async (text) => {
          this.clipboardText = text;
        },
      },
      ...options,
    });
  }

  async invoke<C extends InvokeChannel>(
    channel: C,
    request: InvokeRequest<C>,
    windowId = 1,
  ): Promise<InvokeResponse<C>> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    const parsed = invokeChannels[channel].request.parse(request);
    const result = await handler(parsed, { windowId });
    return invokeChannels[channel].response.parse(result) as InvokeResponse<C>;
  }

  eventsOn<C extends EventChannel>(channel: C, windowId?: number): EventPayload<C>[] {
    return this.events
      .filter((event) => event.channel === channel)
      .filter((event) => windowId === undefined || event.windowId === windowId)
      .map((event) => event.payload as EventPayload<C>);
  }

  closeWindow(windowId: number): void {
    this.windows.delete(windowId);
    for (const listener of this.closeListeners) listener(windowId);
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Waits for promises and setImmediate callbacks queued so far. */
export const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
