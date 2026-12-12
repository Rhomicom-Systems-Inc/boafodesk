import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiRequestTemplate, ApiResponseSummary, SecretStore } from '@boafodesk/contracts';
import type { HostProcess } from './api-host-client';

/** A vault in memory. Set `locked` to make it unavailable. */
export class FakeVault implements SecretStore {
  readonly values = new Map<string, string>();
  locked = false;
  available(): boolean {
    return !this.locked;
  }
  async get(key: string): Promise<string | null> {
    if (this.locked) throw new Error('The vault is locked');
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    if (this.locked) throw new Error('The vault is locked');
    this.values.set(key, value);
  }
  async delete(key: string): Promise<void> {
    if (this.locked) throw new Error('The vault is locked');
    this.values.delete(key);
  }
  async deletePrefix(prefix: string): Promise<void> {
    if (this.locked) throw new Error('The vault is locked');
    for (const key of [...this.values.keys()]) if (key.startsWith(prefix)) this.values.delete(key);
  }
  seal(): Uint8Array {
    throw new Error('Not used');
  }
  unseal(): string {
    throw new Error('Not used');
  }
  /** Stores a secret as the API client does. */
  put(key: string, value: string, origins: string[] = []): void {
    this.values.set(key, JSON.stringify({ value, origins }));
  }
  origins(key: string): string[] {
    const text = this.values.get(key);
    return text === undefined ? [] : (JSON.parse(text) as { origins: string[] }).origins;
  }
}

/** Timers that fire only when a test says so. */
export class FakeTimers {
  private readonly pending = new Map<number, { callback: () => void; ms: number }>();
  private next = 1;
  set(callback: () => void, ms: number): unknown {
    const id = this.next++;
    this.pending.set(id, { callback, ms });
    return id;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  get size(): number {
    return this.pending.size;
  }
  delays(): number[] {
    return [...this.pending.values()].map((entry) => entry.ms);
  }
  /** Runs every timer of `ms` (all when omitted). */
  fire(ms?: number): void {
    for (const [id, entry] of [...this.pending]) {
      if (ms !== undefined && entry.ms !== ms) continue;
      this.pending.delete(id);
      entry.callback();
    }
  }
}

/** A utility process that records messages and lets the test answer. */
export class FakeProcess<Request> implements HostProcess<Request> {
  readonly sent: Request[] = [];
  killed = false;
  private messageListeners: ((message: unknown) => void)[] = [];
  private exitListeners: ((code: number) => void)[] = [];
  constructor(private readonly onPost?: (message: Request, self: FakeProcess<Request>) => void) {}
  postMessage(message: Request): void {
    this.sent.push(message);
    this.onPost?.(message, this);
  }
  onMessage(listener: (message: unknown) => void): void {
    this.messageListeners.push(listener);
  }
  onExit(listener: (code: number) => void): void {
    this.exitListeners.push(listener);
  }
  kill(): void {
    this.killed = true;
    this.exit(0);
  }
  emit(message: unknown): void {
    for (const listener of this.messageListeners) listener(message);
  }
  exit(code: number): void {
    const listeners = this.exitListeners;
    this.exitListeners = [];
    for (const listener of listeners) listener(code);
  }
}

export const tempDir = (): Promise<string> => mkdtemp(join(tmpdir(), 'apiclient-test-'));

/** A GET template with `change` applied. */
export const template = (change: Partial<ApiRequestTemplate> = {}): ApiRequestTemplate => ({
  version: 1,
  name: 'Request',
  method: 'GET',
  url: 'https://api.example.com/items',
  pathParams: [],
  params: [],
  headers: [],
  body: { kind: 'none' },
  auth: { kind: 'none' },
  ...change,
});

/** Lets pending promise callbacks run. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** A 200 response summary with `change` applied. */
export const response = (change: Partial<ApiResponseSummary> = {}): ApiResponseSummary => ({
  status: 200,
  statusText: 'OK',
  headers: [],
  finalUrl: 'https://api.example.com/items',
  redirects: [],
  contentType: 'application/json',
  decodedBytes: 2,
  contentLength: 2,
  timeMs: 5,
  body: { kind: 'text', text: '{}' },
  ...change,
});
