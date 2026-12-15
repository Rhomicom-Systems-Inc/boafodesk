import { describe, expect, it, vi } from 'vitest';
import type { NetToolEvent } from '@boafodesk/contracts';
import type { HostRequest, HostToolJob } from '../host/protocol';
import { IDLE_STOP_MS, MAX_CRASHES, type HostProcess } from './scan-host-client';
import { ToolHostClient } from './tool-host-client';

const job: HostToolJob = { tool: 'ports', target: '192.0.2.7', family: 'auto', ports: [80] };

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
  const client = new ToolHostClient(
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

const event = (runId: string, value: NetToolEvent): unknown => ({
  type: 'tool:event',
  runId,
  event: value,
});

describe('ToolHostClient', () => {
  it('forks on the first run and routes events to the run they belong to', () => {
    const { client, children } = setup();
    const a: NetToolEvent[] = [];
    const b: NetToolEvent[] = [];
    client.start('run-aaaa', job, (value) => a.push(value));
    client.start('run-bbbb', job, (value) => b.push(value));
    expect(children).toHaveLength(1);
    const child = children[0] as FakeChild;
    expect(child.sent).toEqual([
      { type: 'tool:start', runId: 'run-aaaa', job },
      { type: 'tool:start', runId: 'run-bbbb', job },
    ]);
    child.emit(event('run-bbbb', { type: 'resolved', address: '192.0.2.7' }));
    child.emit({ type: 'tool:event', runId: 'run-aaaa', event: { type: 'bogus' } });
    child.emit(event('run-zzzz', { type: 'finished', outcome: 'done' }));
    expect(a).toEqual([]);
    expect(b).toEqual([{ type: 'resolved', address: '192.0.2.7' }]);
  });

  it('refuses a run id already in use', () => {
    const { client } = setup();
    client.start('run-aaaa', job, () => undefined);
    expect(() => client.start('run-aaaa', job, () => undefined)).toThrow();
  });

  it('forwards cancel only for a run in flight', () => {
    const { client, children } = setup();
    client.start('run-aaaa', job, () => undefined);
    client.cancel('run-aaaa');
    client.cancel('run-zzzz');
    expect((children[0] as FakeChild).sent.at(-1)).toEqual({
      type: 'tool:cancel',
      runId: 'run-aaaa',
    });
    expect((children[0] as FakeChild).sent).toHaveLength(2);
  });

  it('ends every run in flight when the process crashes, and starts a new one next time', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client, children } = setup();
    const a: NetToolEvent[] = [];
    const b: NetToolEvent[] = [];
    client.start('run-aaaa', job, (value) => a.push(value));
    client.start('run-bbbb', job, (value) => b.push(value));
    (children[0] as FakeChild).exit(1);
    const crashed = {
      type: 'finished',
      outcome: 'error',
      message: 'The network tools process stopped unexpectedly.',
    };
    expect(a).toEqual([crashed]);
    expect(b).toEqual([crashed]);
    client.start('run-cccc', job, () => undefined);
    expect(children).toHaveLength(2);
    vi.restoreAllMocks();
  });

  it('stops forking after repeated crashes within a minute', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client, children, time } = setup();
    for (let crash = 0; crash < MAX_CRASHES; crash += 1) {
      client.start(`run-crash${crash}`, job, () => undefined);
      (children.at(-1) as FakeChild).exit(1);
    }
    expect(() => client.start('run-next', job, () => undefined)).toThrow('keeps stopping');
    time.now = 61_000;
    expect(() => client.start('run-later', job, () => undefined)).not.toThrow();
    vi.restoreAllMocks();
  });

  it('stops the idle process after the last run finishes', () => {
    const { client, children, timers } = setup();
    client.start('run-aaaa', job, () => undefined);
    const child = children[0] as FakeChild;
    child.emit(event('run-aaaa', { type: 'finished', outcome: 'done' }));
    expect(timers.delays()).toContain(IDLE_STOP_MS);
    timers.fire(IDLE_STOP_MS);
    expect(child.sent.at(-1)).toEqual({ type: 'shutdown' });
    child.exit(0);
    client.start('run-bbbb', job, () => undefined);
    expect(children).toHaveLength(2);
  });

  it('ends runs and kills a process that will not stop when the app closes', async () => {
    const { client, children, timers } = setup();
    const seen: NetToolEvent[] = [];
    client.start('run-aaaa', job, (value) => seen.push(value));
    const stopped = client.stop();
    expect(seen).toEqual([
      {
        type: 'finished',
        outcome: 'error',
        message: 'The tool was stopped because the app is closing.',
      },
    ]);
    timers.fire(1_000);
    await stopped;
    expect((children[0] as FakeChild).killed).toBe(true);
    expect(() => client.start('run-bbbb', job, () => undefined)).toThrow('shutting down');
  });
});
