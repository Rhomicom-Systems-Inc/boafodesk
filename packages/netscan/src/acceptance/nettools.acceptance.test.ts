import { DNS_RECORD_TYPES, type NetToolEvent } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { realToolProbes, ToolService } from '../host';
import type { HostToolJob, ToolHostEvent } from '../host/protocol';

/*
 * Runs the network tools with the real OS commands against the Docker
 * network in ../../acceptance/compose.yml. Runs only inside that network:
 * `packages/netscan/acceptance/run.sh` starts it and sets BOAFODESK_SCAN_ACCEPTANCE=1.
 */

const ENABLED = process.env['BOAFODESK_SCAN_ACCEPTANCE'] === '1';
const DNS_SERVER = '172.30.99.30';

let runs = 0;
async function run(job: HostToolJob, limitMs = 60_000): Promise<NetToolEvent[]> {
  const events: ToolHostEvent[] = [];
  const service = new ToolService((event) => events.push(event), realToolProbes());
  const runId = `accept-${(runs += 1)}`;
  service.handle({ type: 'tool:start', runId, job });
  const deadline = Date.now() + limitMs;
  for (;;) {
    const mine = events.map((event) => event.event);
    if (mine.some((event) => event.type === 'finished')) return mine;
    if (Date.now() > deadline) throw new Error(`${job.tool} did not finish in time`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.runIf(ENABLED)('network tools on the Docker test network', () => {
  it('pings a container once a second', async () => {
    const started = Date.now();
    const events = await run({ tool: 'ping', target: '172.30.99.10', family: '4', count: 3 });
    const echoes = events.filter((event) => event.type === 'ping');
    expect(echoes).toHaveLength(3);
    for (const echo of echoes) expect(echo.rttMs).not.toBeNull();
    // Three echoes one second apart take at least two seconds.
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
    expect(events.at(-1)).toEqual({ type: 'finished', outcome: 'done' });
  }, 30_000);

  it('reports a lost echo for an address with no host', async () => {
    const events = await run({ tool: 'ping', target: '172.30.99.99', family: '4', count: 1 });
    expect(events.filter((event) => event.type === 'ping')).toEqual([
      { type: 'ping', seq: 1, rttMs: null },
    ]);
  }, 30_000);

  it('traces the route to a container in one hop', async () => {
    const events = await run({ tool: 'traceroute', target: '172.30.99.11', family: '4' });
    const hops = events.filter((event) => event.type === 'hop').map((event) => event.hop);
    expect(hops.at(-1)?.hop).toBe(1);
    expect(hops.at(-1)?.addresses).toEqual(['172.30.99.11']);
    // Docker's DNS names the container.
    expect(events.some((event) => event.type === 'name' && /boafodesk-scan/.test(event.name))).toBe(
      true,
    );
    expect(events.at(-1)).toEqual({ type: 'finished', outcome: 'done' });
  }, 60_000);

  it('checks open and closed ports', async () => {
    const events = await run({
      tool: 'ports',
      target: '172.30.99.11',
      family: 'auto',
      ports: [80, 81],
    });
    const states = Object.fromEntries(
      events.flatMap((event) =>
        event.type === 'port' ? [[event.result.port, event.result.state]] : [],
      ),
    );
    expect(states).toEqual({ 80: 'open', 81: 'closed' });
  }, 30_000);

  it.each(DNS_RECORD_TYPES)(
    'looks up %s records from the zone file server',
    async (type) => {
      const name =
        type === 'CNAME'
          ? 'www.example.test'
          : type === 'SRV'
            ? '_sip._tcp.example.test'
            : type === 'PTR'
              ? '192.0.2.1'
              : 'example.test';
      const events = await run({ tool: 'dns', name, type, server: DNS_SERVER });
      const answer = events.find((event) => event.type === 'dns');
      expect(answer?.type === 'dns' && answer.result.status).toBe('ok');
      expect(answer?.type === 'dns' && answer.result.records.length).toBeGreaterThan(0);
      expect(answer?.type === 'dns' && answer.result.server).toBe(DNS_SERVER);
    },
    30_000,
  );
});
