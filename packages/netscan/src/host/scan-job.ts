import { setMaxListeners } from 'node:events';
import { inSubnet, isPrivate, isLoopback, type Subnet } from '../shared/ipv4';
import { AbortedError, ProbeLimiter, type LimiterClock } from './limiter';
import type { NameLookup } from './names';
import type { NeighborTable } from './neighbors';
import type { Pinger } from './ping';
import type { FoundHost, RunningPhase, ScanJob } from './protocol';
import type { ConnectOutcome, Connector } from './tcp';

/** Ports tried, in order, on hosts that do not answer ping. */
export const DISCOVERY_PORTS: readonly number[] = [80, 443, 22, 445, 3389];
/** Port tried on the gateway to tell a blocked local network from a quiet one. */
const GATEWAY_PORT = 80;

/** The probes a scan uses. The real ones live in ping.ts, tcp.ts, names.ts and neighbors.ts. */
export interface ScanProbes {
  /** Null when the OS has no usable ping. */
  readonly ping: Pinger | null;
  readonly connect: Connector;
  /** Called once per scan; the lookup it returns is cancelled with the signal. */
  readonly reverseDns: (signal: AbortSignal) => NameLookup;
  readonly mdns: NameLookup;
  readonly netbios: NameLookup;
  readonly neighbors: () => Promise<NeighborTable>;
  readonly clock?: LimiterClock;
}

export interface ScanReport {
  progress(phase: RunningPhase, done: number, total: number, permissionDenied: boolean): void;
  /** A host was found or something about it changed. Called with a fresh copy each time. */
  host(host: FoundHost): void;
}

export type ScanOutcome = 'done' | 'cancelled';

const isAbort = (error: unknown): boolean =>
  error instanceof AbortedError || (error instanceof Error && error.name === 'AbortError');

/** Runs `task` for 0..count-1 on at most `workers` at once, stopping early once `signal` aborts. */
async function pool(
  count: number,
  workers: number,
  signal: AbortSignal,
  task: (index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!signal.aborted) {
      const index = next;
      next += 1;
      if (index >= count) return;
      await task(index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, count) }, worker));
  if (signal.aborted) throw new AbortedError();
}

/**
 * Tells whether the OS blocks local network access: true only when every
 * TCP probe to a local subnet, the gateway's included, failed with a
 * permission or no-route error and nothing local answered at all.
 */
class DenialTracker {
  private answered = false;
  private denied = 0;
  private other = 0;
  private gateway: ConnectOutcome | null = null;

  answer(): void {
    this.answered = true;
  }

  connect(outcome: ConnectOutcome): void {
    if (outcome === 'open' || outcome === 'refused') this.answered = true;
    else if (outcome === 'denied') this.denied += 1;
    else this.other += 1;
  }

  gatewayResult(outcome: ConnectOutcome): void {
    this.gateway = outcome;
    this.connect(outcome);
  }

  get permissionDenied(): boolean {
    if (this.answered || this.other > 0 || this.denied === 0) return false;
    return this.gateway === null || this.gateway === 'denied';
  }
}

/** Runs one scan's discovery, name and port phases. Throws only on a programming error. */
export async function runScan(
  job: ScanJob,
  probes: ScanProbes,
  signal: AbortSignal,
  report: ScanReport,
): Promise<ScanOutcome> {
  // Every in-flight probe adds a listener; the pool bounds them by the concurrency.
  setMaxListeners(job.maxConcurrency * 4 + 16, signal);
  const limiter = new ProbeLimiter(job.maxConcurrency, job.maxRatePerSecond, probes.clock);
  try {
    await scan(job, probes, signal, report, limiter);
    return 'done';
  } catch (error) {
    if (isAbort(error) && signal.aborted) return 'cancelled';
    throw error;
  } finally {
    limiter.dispose();
  }
}

async function scan(
  job: ScanJob,
  probes: ScanProbes,
  signal: AbortSignal,
  report: ScanReport,
  limiter: ProbeLimiter,
): Promise<void> {
  const subnets: readonly Subnet[] = job.linkSubnets;
  const isLocal = (address: number): boolean =>
    isLoopback(address) || subnets.some((subnet) => inSubnet(address, subnet));
  const onLink = (address: number): boolean => subnets.some((subnet) => inSubnet(address, subnet));
  const hosts = new Map<number, FoundHost>();
  const update = (address: number, change: Partial<FoundHost>): void => {
    const before = hosts.get(address) ?? {
      ip: address,
      rttMs: null,
      mac: null,
      reverseDns: null,
      mdnsName: null,
      netbiosName: null,
      openPorts: null,
    };
    const after = { ...before, ...change };
    hosts.set(address, after);
    report.host({ ...after, openPorts: after.openPorts && [...after.openPorts] });
  };
  const denial = new DenialTracker();
  let ping = probes.ping;
  const workers = job.maxConcurrency;

  // ---- discovery ----
  const total = job.addresses.length;
  let done = 0;
  report.progress('discovery', 0, total, false);

  const tryPing = async (address: number): Promise<boolean> => {
    const pinger = ping;
    if (!pinger) return false;
    try {
      const result = await limiter.run(signal, () => pinger(address, signal));
      if (!result.alive) return false;
      if (onLink(address)) denial.answer();
      update(address, { rttMs: result.rttMs });
      return true;
    } catch (error) {
      if (isAbort(error)) throw error;
      // ping could not start (removed, or not allowed in a sandbox): go on with TCP only.
      console.error(
        'scan-host: ping failed, using TCP only:',
        error instanceof Error ? error.message : error,
      );
      ping = null;
      return false;
    }
  };

  const tryConnect = async (address: number): Promise<void> => {
    for (const port of DISCOVERY_PORTS) {
      const result = await limiter.run(signal, () => probes.connect(address, port, signal));
      if (signal.aborted) throw new AbortedError();
      if (onLink(address)) denial.connect(result.outcome);
      if (result.outcome === 'open' || result.outcome === 'refused') {
        update(address, { rttMs: result.rttMs });
        return;
      }
      // The OS refused to send at all: other ports will not do better.
      if (result.outcome === 'denied') return;
    }
  };

  const gateway = job.gateway;
  const gatewayCheck =
    gateway !== null && onLink(gateway) && job.addresses.some(onLink)
      ? limiter
          .run(signal, () => probes.connect(gateway, GATEWAY_PORT, signal))
          .then(
            (result) => denial.gatewayResult(result.outcome),
            (error: unknown) => {
              // A cancel is handled by the discovery pool below; anything else is a bug to see.
              if (!isAbort(error)) console.error('scan-host: gateway probe failed:', error);
            },
          )
      : Promise.resolve();

  await pool(total, workers, signal, async (index) => {
    const address = job.addresses[index] as number;
    if (!(await tryPing(address))) await tryConnect(address);
    done += 1;
    report.progress('discovery', done, total, false);
  });
  await gatewayCheck;
  const permissionDenied = denial.permissionDenied;
  report.progress('discovery', total, total, permissionDenied);

  const alive = [...hosts.keys()].sort((a, b) => a - b);
  if (alive.length === 0) return;

  // MACs come from the neighbor table, which the probes above just filled.
  if (alive.some(onLink)) {
    try {
      const table = await probes.neighbors();
      for (const address of alive) {
        const mac = onLink(address) ? table.get(address) : undefined;
        if (mac !== undefined) update(address, { mac });
      }
    } catch (error) {
      console.error(
        'scan-host: reading the neighbor table failed:',
        error instanceof Error ? error.message : error,
      );
    }
  }
  if (signal.aborted) throw new AbortedError();

  // ---- names ----
  if (job.resolveNames) {
    const reverseDns = probes.reverseDns(signal);
    let named = 0;
    report.progress('names', 0, alive.length, permissionDenied);
    const lookup = async (lookupName: NameLookup, address: number): Promise<string | null> =>
      limiter.run(signal, () => lookupName(address, signal));
    await pool(alive.length, workers, signal, async (index) => {
      const address = alive[index] as number;
      const [reverse, mdns, netbios] = await Promise.all([
        lookup(reverseDns, address),
        isLocal(address) ? lookup(probes.mdns, address) : Promise.resolve(null),
        isLocal(address) || isPrivate(address)
          ? lookup(probes.netbios, address)
          : Promise.resolve(null),
      ]);
      if (reverse !== null || mdns !== null || netbios !== null) {
        update(address, { reverseDns: reverse, mdnsName: mdns, netbiosName: netbios });
      }
      named += 1;
      report.progress('names', named, alive.length, permissionDenied);
    });
  }

  // ---- ports ----
  const ports = job.ports;
  if (ports.length === 0) return;
  const probeCount = Math.min(alive.length * ports.length, job.maxPortProbes);
  const open = new Map<number, number[]>();
  const remaining = new Map<number, number>();
  for (let index = 0; index < probeCount; index += ports.length) {
    const address = alive[index / ports.length] as number;
    remaining.set(address, Math.min(ports.length, probeCount - index));
    open.set(address, []);
  }
  let checked = 0;
  report.progress('ports', 0, probeCount, permissionDenied);
  await pool(probeCount, workers, signal, async (index) => {
    const address = alive[Math.floor(index / ports.length)] as number;
    const port = ports[index % ports.length] as number;
    const result = await limiter.run(signal, () => probes.connect(address, port, signal));
    if (signal.aborted) throw new AbortedError();
    const list = open.get(address) as number[];
    if (result.outcome === 'open') list.push(port);
    const left = (remaining.get(address) ?? 1) - 1;
    remaining.set(address, left);
    if (left === 0) update(address, { openPorts: [...list].sort((a, b) => a - b) });
    checked += 1;
    report.progress('ports', checked, probeCount, permissionDenied);
  });
}
