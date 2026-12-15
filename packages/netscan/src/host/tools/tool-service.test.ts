import { describe, expect, it, vi } from 'vitest';
import type { NetToolEvent } from '@boafodesk/contracts';
import type { HostToolJob, ToolHostEvent } from '../protocol';
import { ToolService, type ToolProbes } from './tool-service';

const unused = (): Promise<never> => Promise.reject(new Error('not expected in this test'));

function probes(overrides: Partial<ToolProbes> = {}): ToolProbes {
  return {
    platform: 'linux',
    env: {},
    run: unused,
    stream: unused,
    lookup: async () => [{ address: '192.0.2.7', family: 4 }],
    find: async (paths) => paths[0] ?? null,
    reverse: async () => null,
    connect: async (_address, port) => ({ port, state: 'open', ms: 1, code: null }),
    dns: {},
    tls: { ca: () => [] },
    ...overrides,
  };
}

/** Runs one job and resolves with its events once it has finished. */
function runJob(
  service: ToolService,
  events: ToolHostEvent[],
  job: HostToolJob,
  runId = 'run-0001',
): Promise<NetToolEvent[]> {
  service.handle({ type: 'tool:start', runId, job });
  return finished(events, runId);
}

async function finished(events: ToolHostEvent[], runId: string): Promise<NetToolEvent[]> {
  for (let tries = 0; tries < 200; tries += 1) {
    const mine = events.filter((event) => event.runId === runId).map((event) => event.event);
    if (mine.some((event) => event.type === 'finished')) return mine;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`run ${runId} did not finish`);
}

const setup = (
  overrides: Partial<ToolProbes> = {},
): { service: ToolService; events: ToolHostEvent[] } => {
  const events: ToolHostEvent[] = [];
  return { service: new ToolService((event) => events.push(event), probes(overrides)), events };
};

describe('ToolService', () => {
  it('checks ports and ends with one finished event', async () => {
    const { service, events } = setup();
    const seen = await runJob(service, events, {
      tool: 'ports',
      target: 'host.test',
      family: 'auto',
      ports: [22, 80],
    });
    expect(seen[0]).toEqual({ type: 'resolved', address: '192.0.2.7' });
    expect(seen.filter((event) => event.type === 'port')).toHaveLength(2);
    expect(seen.filter((event) => event.type === 'finished')).toEqual([
      { type: 'finished', outcome: 'done' },
    ]);
  });

  it('pings with the ping it found and reports each echo', async () => {
    const files: string[] = [];
    const { service, events } = setup({
      run: async (file) => {
        files.push(file);
        return { code: 0, stdout: '64 bytes from 192.0.2.7: icmp_seq=1 ttl=64 time=1.5 ms' };
      },
    });
    const seen = await runJob(service, events, {
      tool: 'ping',
      target: '192.0.2.7',
      family: 'auto',
      count: 1,
    });
    expect(seen).toContainEqual({ type: 'ping', seq: 1, rttMs: 1.5 });
    expect(files[0]?.startsWith('/')).toBe(true);
  });

  it('says when no ping or traceroute command exists', async () => {
    const { service, events } = setup({ find: async () => null });
    const ping = await runJob(
      service,
      events,
      { tool: 'ping', target: '192.0.2.7', family: 'auto', count: 1 },
      'run-ping1',
    );
    expect(ping.at(-1)).toEqual({
      type: 'finished',
      outcome: 'error',
      message: 'No ping command was found on this computer.',
    });
    const trace = await runJob(
      service,
      events,
      { tool: 'traceroute', target: '192.0.2.7', family: 'auto' },
      'run-trace1',
    );
    expect(trace.at(-1)).toEqual({
      type: 'finished',
      outcome: 'error',
      message: 'No traceroute command was found on this computer.',
    });
  });

  it('sends hop names before the trace finishes, once per address', async () => {
    const asked: string[] = [];
    const { service, events } = setup({
      stream: async (_file, _args, options) => {
        options.onLine(' 1  192.0.2.1  1.0 ms  1.1 ms  1.2 ms');
        options.onLine(' 2  192.0.2.7  2.0 ms');
        options.onLine('    192.0.2.1  2.2 ms');
        return { code: 0 };
      },
      reverse: async (address) => {
        asked.push(address);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return address === '192.0.2.1' ? 'gw.example.test\u0007' : null;
      },
    });
    const seen = await runJob(service, events, {
      tool: 'traceroute',
      target: '192.0.2.7',
      family: 'auto',
    });
    expect(asked).toEqual(['192.0.2.1', '192.0.2.7']);
    const names = seen.filter((event) => event.type === 'name');
    expect(names).toHaveLength(1);
    expect(names[0]).toMatchObject({ address: '192.0.2.1' });
    expect(seen.at(-1)).toEqual({ type: 'finished', outcome: 'done' });
  });

  it('reports a trace stopped by its time limit', async () => {
    const { service, events } = setup({ stream: async () => ({ code: null }) });
    const seen = await runJob(service, events, {
      tool: 'traceroute',
      target: '192.0.2.7',
      family: 'auto',
    });
    expect(seen.at(-1)).toEqual({
      type: 'finished',
      outcome: 'error',
      message: 'The trace was stopped because it took too long.',
    });
  });

  it('ends a cancelled run with cancelled and nothing after it', async () => {
    const { service, events } = setup({
      connect: (_address, port, signal) =>
        new Promise((resolve) =>
          signal.addEventListener('abort', () =>
            resolve({ port, state: 'timeout', ms: null, code: null }),
          ),
        ),
    });
    service.handle({
      type: 'tool:start',
      runId: 'run-cancel',
      job: { tool: 'ports', target: '192.0.2.7', family: 'auto', ports: [1, 2] },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    service.handle({ type: 'tool:cancel', runId: 'run-cancel' });
    const seen = await finished(events, 'run-cancel');
    expect(seen.filter((event) => event.type === 'port')).toEqual([]);
    expect(seen.at(-1)).toEqual({ type: 'finished', outcome: 'cancelled' });
  });

  it('hides internal errors behind a plain message', async () => {
    const { service, events } = setup({
      connect: () => Promise.reject(new Error('/secret/path exploded')),
    });
    const original = console.error;
    console.error = () => undefined;
    try {
      const seen = await runJob(service, events, {
        tool: 'ports',
        target: '192.0.2.7',
        family: 'auto',
        ports: [1],
      });
      expect(seen.at(-1)).toEqual({
        type: 'finished',
        outcome: 'error',
        message: 'The tool stopped because of an internal error.',
      });
    } finally {
      console.error = original;
    }
  });

  it('sends a host name as SNI and an address only with a given name', async () => {
    const names: (string | null)[] = [];
    const { service, events } = setup({
      tls: { ca: () => [] },
    });
    // Replace the TLS check through its dependency: refuse at once and record the name.
    const inspect = await import('./tls-tool');
    const spy = vi.spyOn(inspect, 'inspectTls');
    spy.mockImplementation(async (_target, _port, serverName) => {
      names.push(serverName);
      throw new (await import('./resolve')).ToolError('stop');
    });
    try {
      await runJob(
        service,
        events,
        { tool: 'tls', target: 'host.test.', family: 'auto', port: 443, serverName: null },
        'run-tls-1',
      );
      await runJob(
        service,
        events,
        { tool: 'tls', target: '192.0.2.7', family: 'auto', port: 443, serverName: null },
        'run-tls-2',
      );
      await runJob(
        service,
        events,
        { tool: 'tls', target: '192.0.2.7', family: 'auto', port: 443, serverName: 'a.test' },
        'run-tls-3',
      );
    } finally {
      spy.mockRestore();
    }
    expect(names).toEqual(['host.test', null, 'a.test']);
  });

  it('cancels every run on shutdown', async () => {
    const { service, events } = setup({
      connect: (_address, port, signal) =>
        new Promise((resolve) =>
          signal.addEventListener('abort', () =>
            resolve({ port, state: 'timeout', ms: null, code: null }),
          ),
        ),
    });
    for (const runId of ['run-aaaa', 'run-bbbb']) {
      service.handle({
        type: 'tool:start',
        runId,
        job: { tool: 'ports', target: '192.0.2.7', family: 'auto', ports: [1] },
      });
    }
    service.shutdown();
    expect((await finished(events, 'run-aaaa')).at(-1)).toEqual({
      type: 'finished',
      outcome: 'cancelled',
    });
    expect((await finished(events, 'run-bbbb')).at(-1)).toEqual({
      type: 'finished',
      outcome: 'cancelled',
    });
  });
});
