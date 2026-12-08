import { describe, expect, it, vi } from 'vitest';
import type { HostRequest, ScanJob } from '../host/protocol';
import { IDLE_STOP_MS, MAX_CRASHES, ScanHostClient, type HostProcess } from './scan-host-client';

const job: ScanJob = {
  addresses: [167772161],
  ports: [],
  resolveNames: false,
  maxConcurrency: 4,
  maxRatePerSecond: 100,
  maxPortProbes: 10,
  linkSubnets: [],
  gateway: null,
};

class FakeChild implements HostProcess {
  readonly sent: HostRequest[] = [];
  killed = false;
  private messageListener: (message: unknown) => void = () => undefined;
  private exitListener: (code: number) => void = () => undefined;
  postMessage(message: HostRequest): void {
    this.sent.push(message);
  }
  onMessage(listener: (message: unknown) => void): void {
    this.messageListener = listener;
  }
  onExit(listener: (code: number) => void): void {
    this.exitListener = listener;
  }
  kill(): void {
    this.killed = true;
  }
  emit(message: unknown): void {
    this.messageListener(message);
  }
  exit(code: number): void {
    this.exitListener(code);
  }
}

class FakeTimers {
  private readonly pending = new Map<number, { ms: number; callback: () => void }>();
  private next = 1;
  set(callback: () => void, ms: number): unknown {
    const id = this.next++;
    this.pending.set(id, { ms, callback });
    return id;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  delays(): number[] {
    return [...this.pending.values()].map((timer) => timer.ms);
  }
  fire(ms: number): void {
    for (const [id, timer] of [...this.pending]) {
      if (timer.ms !== ms) continue;
      this.pending.delete(id);
      timer.callback();
    }
  }
}

function setup(time = { now: 0 }) {
  const children: FakeChild[] = [];
  const timers = new FakeTimers();
  const client = new ScanHostClient(
    () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    timers,
    () => time.now,
  );
  return { client, children, timers, time };
}

describe('ScanHostClient', () => {
  it('forks on start, forwards valid events and drops malformed ones', () => {
    const { client, children } = setup();
    const events: unknown[] = [];
    client.start('scan-1', job, (event) => events.push(event));
    expect(children).toHaveLength(1);
    expect(children[0]?.sent[0]).toEqual({ type: 'scan:start', scanId: 'scan-1', job });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    children[0]?.emit({ type: 'hosts', scanId: 'scan-1', hosts: [{ ip: -1 }] });
    children[0]?.emit({
      type: 'progress',
      scanId: 'other',
      phase: 'discovery',
      done: 0,
      total: 1,
      permissionDenied: false,
    });
    spy.mockRestore();
    children[0]?.emit({
      type: 'progress',
      scanId: 'scan-1',
      phase: 'discovery',
      done: 0,
      total: 1,
      permissionDenied: false,
    });
    expect(events).toHaveLength(1);
    expect(() => client.start('scan-2', job, () => undefined)).toThrow('already running');
    client.cancel('scan-1');
    expect(children[0]?.sent.at(-1)).toEqual({ type: 'scan:cancel', scanId: 'scan-1' });
  });

  it('stops the child after the idle time and forks a new one for the next scan', () => {
    const { client, children, timers } = setup();
    client.start('scan-1', job, () => undefined);
    children[0]?.emit({ type: 'finished', scanId: 'scan-1', outcome: 'done' });
    expect(timers.delays()).toEqual([IDLE_STOP_MS]);
    timers.fire(IDLE_STOP_MS);
    expect(children[0]?.sent.at(-1)).toEqual({ type: 'shutdown' });
    children[0]?.exit(0);
    client.start('scan-2', job, () => undefined);
    expect(children).toHaveLength(2);
  });

  it('kills a child that does not exit within the grace time', () => {
    const { client, children, timers } = setup();
    client.start('scan-1', job, () => undefined);
    children[0]?.emit({ type: 'finished', scanId: 'scan-1', outcome: 'done' });
    timers.fire(IDLE_STOP_MS);
    timers.fire(1000);
    expect(children[0]?.killed).toBe(true);
  });

  it('ends the scan with an error on a crash and refuses after too many', () => {
    const { client, children, time } = setup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (let crash = 0; crash < MAX_CRASHES; crash += 1) {
      const events: unknown[] = [];
      client.start(`scan-${crash}`, job, (event) => events.push(event));
      children.at(-1)?.exit(1);
      expect(events).toEqual([
        {
          type: 'finished',
          scanId: `scan-${crash}`,
          outcome: 'error',
          message: 'The scan process stopped unexpectedly.',
        },
      ]);
    }
    expect(() => client.start('scan-x', job, () => undefined)).toThrow('keeps stopping');
    time.now = 60_001;
    client.start('scan-y', job, () => undefined);
    spy.mockRestore();
    expect(children).toHaveLength(MAX_CRASHES + 1);
  });

  it('ends the running scan and refuses new ones once stopped', async () => {
    const { client, children } = setup();
    const events: unknown[] = [];
    client.start('scan-1', job, (event) => events.push(event));
    const stopped = client.stop();
    children[0]?.exit(0);
    await stopped;
    expect(events).toHaveLength(1);
    expect(children[0]?.sent.at(-1)).toEqual({ type: 'shutdown' });
    expect(() => client.start('scan-2', job, () => undefined)).toThrow('shutting down');
  });
});
