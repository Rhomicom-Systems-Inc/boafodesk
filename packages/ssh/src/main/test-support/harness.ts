import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  eventChannels,
  invokeChannels,
  type CreateRemoteHostExtension,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
  type MainServices,
  type PathAccess,
  type SecretStore,
} from '@boafodesk/contracts';
import { hostEventSchema, hostRequestSchema, type HostRequest } from '../../host/protocol';
import { RemoteHostService } from '../../host/service';
import type { ConnectionManager } from '../connection-manager';
import type { SshParser } from '../parser';
import { registerSshMain } from '../ssh-main';
import { knownHostsParser } from './parser';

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

interface SentEvent {
  windowId: number;
  channel: EventChannel;
  payload: unknown;
}

type Waiter = { match(event: SentEvent): boolean; resolve(event: SentEvent): void };

export interface HarnessOptions {
  /** Runs beside the connections in remote-host, as the transfer engine does. */
  extension?: CreateRemoteHostExtension;
  /** Local paths uploads may read. Default: everything. */
  allowed?: (path: string) => boolean;
  /** Folder the download dialog "picks". Null acts as cancel. */
  downloadFolder?: string | null;
  /** Key file the key dialog "picks". Null acts as cancel. */
  keyFile?: string | null;
  parser?: SshParser;
  detachGraceMs?: number;
}

/**
 * Runs the SSH main module against a fake registry, with remote-host's
 * service in the same process. Messages both ways go through the same zod
 * schemas the real process boundary uses.
 */
export class Harness {
  readonly root = mkdtempSync(join(tmpdir(), 'kd-ssh-'));
  readonly userData = join(this.root, 'user-data');
  readonly home = join(this.root, 'home');
  readonly secrets = new MemorySecretStore();
  readonly events: SentEvent[] = [];
  readonly manager: ConnectionManager;
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private readonly shutdown: (() => void | Promise<void>)[] = [];
  private readonly closeListeners: ((windowId: number) => void)[] = [];
  private readonly waiters = new Set<Waiter>();
  private service: RemoteHostService | null = null;
  private crashHost: (() => void) | null = null;
  /** Services this module provided with registry.provide. */
  readonly provided: Partial<MainServices> = {};
  /** Requests main posted to remote-host, after schema parsing. */
  readonly posted: HostRequest[] = [];
  /** Paths main granted the page access to. */
  readonly granted: string[] = [];

  constructor(options: HarnessOptions = {}) {
    const services: Partial<MainServices> = {
      secrets: this.secrets,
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
        for (const waiter of this.waiters) {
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
        this.provided[name] = service;
      },
      service: (name) => {
        const found = services[name];
        if (!found) throw new Error(`No module provides the service: ${name}`);
        return found as never;
      },
    };
    this.manager = registerSshMain(registry, {
      userData: this.userData,
      homedir: this.home,
      parser: options.parser ?? knownHostsParser(),
      configContext: {
        homedir: this.home,
        localUser: 'tester',
        localHost: 'localhost',
        readFile: () => null,
        expandGlob: () => [],
      },
      sharedKnownHosts: [join(this.home, '.ssh', 'known_hosts')],
      platform: process.platform,
      env: {},
      startHost: (onEvent, onCrash) => {
        const service = new RemoteHostService((event) => {
          // Copy through the schema, as the process boundary would.
          const parsed = hostEventSchema.parse(event);
          setImmediate(() => onEvent(parsed));
        }, options.extension);
        this.service = service;
        this.crashHost = () => {
          void service.shutdown();
          onCrash();
        };
        return {
          post: (request) => {
            const parsed = hostRequestSchema.parse(request);
            this.posted.push(parsed);
            if (parsed.type === 'shutdown') service.shutdown();
            else service.handle(parsed);
          },
          stop: async () => service.shutdown(),
        };
      },
      broadcastProfilesChanged: () => registry.send(1, 'ssh:profilesChanged', {}),
      pickFolder: async () => options.downloadFolder ?? null,
      pickKeyFile: async () => options.keyFile ?? null,
      onWindowClosed: (listener) => this.closeListeners.push(listener),
      ...(options.detachGraceMs !== undefined ? { detachGraceMs: options.detachGraceMs } : {}),
      exists: () => false,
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

  /** Resolves with the first event (already sent or still to come) that matches. */
  waitFor<C extends EventChannel>(
    channel: C,
    match: (payload: EventPayload<C>) => boolean = () => true,
    timeoutMs = 10_000,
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

  closeWindow(windowId: number): void {
    for (const listener of this.closeListeners) listener(windowId);
  }

  /** Acts as if remote-host died: main is told, and its connections end. */
  crash(): void {
    this.crashHost?.();
  }

  get hostConnections(): number {
    return this.service?.size ?? 0;
  }

  async dispose(): Promise<void> {
    for (const listener of this.shutdown) await listener();
    // The SFTP server can still be closing files in the folder, which makes
    // the first attempt fail with ENOTEMPTY. Retrying gives it time to finish.
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
