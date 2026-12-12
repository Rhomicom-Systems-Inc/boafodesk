import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  eventChannels,
  invokeChannels,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
  type MainServices,
  type PathAccess,
  type RemoteHostAccess,
  type SecretStore,
  type SettingsStore,
  type TransferSiteWriter,
} from '@boafodesk/contracts';
import { engineEventSchema, engineRequestSchema, type EngineRequest } from '../engine/protocol';
import { registerTransferMain, type TransferMain, type TransferMainDeps } from './transfer-main';

export class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();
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

class MemorySettings implements SettingsStore {
  readonly values = new Map<string, unknown>();
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
  get<T>(key: string): T {
    return this.values.get(key) as T;
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
    for (const listener of this.listeners.get(key) ?? []) listener(value);
  }
  onChange(key: string, listener: (value: unknown) => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }
}

/** Replies to an engine request. Return nothing to stay silent. */
export type EngineScript = (request: EngineRequest, engine: FakeEngine) => void;

/**
 * Stands in for the remote-host process and its transfer engine. Messages
 * pass through the protocol schemas both ways, as at the process boundary.
 */
export class FakeEngine implements RemoteHostAccess {
  readonly received: EngineRequest[] = [];
  readonly sshLabels = new Map<string, string>();
  /** Entries "closedId>liveId@windowId" that sameSshTarget accepts. */
  readonly sameTargets = new Set<string>();
  script: EngineScript = () => undefined;
  private readonly eventListeners = new Set<(event: unknown) => void>();
  private readonly crashListeners = new Set<() => void>();
  private readonly sshClosedListeners = new Set<(id: string) => void>();

  postTransfer(message: unknown): void {
    const request = engineRequestSchema.parse(message);
    this.received.push(request);
    this.script(request, this);
  }

  onTransferEvent(listener: (event: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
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

  sameSshTarget(closedId: string, liveId: string, windowId: number): boolean {
    return this.sameTargets.has(`${closedId}>${liveId}@${windowId}`);
  }

  postVnc(): void {}

  onVncEvent(): () => void {
    return () => undefined;
  }

  sshConnectionReady(): boolean {
    return false;
  }

  adoptSshConnection(): boolean {
    return false;
  }

  closeSshConnection(): void {}

  /** Sends an event to main on a later turn, as the process would. */
  emit(event: unknown): void {
    const parsed = engineEventSchema.parse(event);
    setImmediate(() => {
      for (const listener of [...this.eventListeners]) listener(parsed);
    });
  }

  reply(requestId: string, value: unknown): void {
    this.emit({ type: 'result', requestId, ok: true, value });
  }

  fail(requestId: string, error: string): void {
    this.emit({ type: 'result', requestId, ok: false, error });
  }

  crash(): void {
    for (const listener of [...this.crashListeners]) listener();
  }

  sshClosed(id: string): void {
    for (const listener of [...this.sshClosedListeners]) listener(id);
  }

  ofType<T extends EngineRequest['type']>(type: T): Extract<EngineRequest, { type: T }>[] {
    return this.received.filter(
      (request): request is Extract<EngineRequest, { type: T }> => request.type === type,
    );
  }
}

export interface SentEvent {
  windowId: number;
  channel: EventChannel;
  payload: unknown;
}

type Waiter = { match(event: SentEvent): boolean; resolve(event: SentEvent): void };

export interface HarnessOptions extends Partial<TransferMainDeps> {
  allowed?: (path: string) => boolean;
  windows?: number[];
}

/** Runs the transfer main module against a fake registry and a fake engine. */
export class Harness {
  readonly root = mkdtempSync(join(tmpdir(), 'kd-transfer-'));
  readonly userData = join(this.root, 'user-data');
  readonly secrets = new MemorySecretStore();
  readonly settings = new MemorySettings();
  readonly engine = new FakeEngine();
  readonly granted: string[] = [];
  readonly events: SentEvent[] = [];
  readonly main: TransferMain;
  readonly provided = new Map<string, unknown>();
  readonly closeListeners: ((windowId: number) => void)[] = [];
  readonly shutdown: (() => void | Promise<void>)[] = [];
  pickedFolder: string | null = null;
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private readonly waiters = new Set<Waiter>();
  private ids = 0;

  constructor(options: HarnessOptions = {}) {
    this.settings.values.set('transfer.maxConnectionsPerServer', 2);
    this.settings.values.set('transfer.retries', 3);
    const services: Partial<MainServices> = {
      secrets: this.secrets,
      settings: this.settings,
      remoteHost: this.engine,
      paths: {
        isAllowed: options.allowed ?? (() => true),
        grant: (path) => {
          this.granted.push(path);
        },
        projectFolders: () => [],
      } satisfies PathAccess,
    };
    const registry: MainRegistry = {
      handle: (channel, handler) => {
        this.handlers.set(channel, handler as never);
      },
      send: (windowId, channel, payload) => {
        const event = { windowId, channel, payload: eventChannels[channel].parse(payload) };
        this.events.push(event);
        for (const waiter of [...this.waiters]) {
          if (waiter.match(event)) {
            this.waiters.delete(waiter);
            waiter.resolve(event);
          }
        }
      },
      registerSetting: () => undefined,
      sendPort: () => false,
      registerMigrations: () => undefined,
      onReady: () => undefined,
      onShutdown: (listener) => {
        this.shutdown.push(listener);
      },
      provide: (name, service) => {
        this.provided.set(name, service);
      },
      service: (name) => {
        const found = services[name];
        if (!found) throw new Error(`No module provides the service: ${name}`);
        return found as never;
      },
    };
    const windows = options.windows ?? [1];
    this.main = registerTransferMain(registry, {
      userData: this.userData,
      windowIds: () => windows,
      pickFolder: async () => this.pickedFolder,
      onWindowClosed: (listener) => this.closeListeners.push(listener),
      newId: () => `id-${(this.ids += 1)}`,
      watch: () => () => undefined,
      ...options,
    });
  }

  get siteWriter(): TransferSiteWriter {
    return this.provided.get('transferSites') as TransferSiteWriter;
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

  /** Resolves with the first event (already sent or still to come) that matches. */
  waitFor<C extends EventChannel>(
    channel: C,
    match: (payload: EventPayload<C>) => boolean = () => true,
    timeoutMs = 2000,
  ): Promise<EventPayload<C>> {
    const test = (event: SentEvent): boolean =>
      event.channel === channel && match(event.payload as EventPayload<C>);
    const seen = this.events.find(test);
    if (seen) return Promise.resolve(seen.payload as EventPayload<C>);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        match: test,
        resolve: (event) => {
          clearTimeout(timer);
          resolve(event.payload as EventPayload<C>);
        },
      };
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        reject(new Error(`Timed out waiting for ${channel}`));
      }, timeoutMs);
      this.waiters.add(waiter);
    });
  }

  eventsOn<C extends EventChannel>(channel: C): EventPayload<C>[] {
    return this.events
      .filter((event) => event.channel === channel)
      .map((event) => event.payload as EventPayload<C>);
  }

  closeWindow(windowId: number): void {
    for (const listener of this.closeListeners) listener(windowId);
  }

  async dispose(): Promise<void> {
    for (const listener of this.shutdown) await listener();
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Waits for timers and setImmediate callbacks queued so far. */
export const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
