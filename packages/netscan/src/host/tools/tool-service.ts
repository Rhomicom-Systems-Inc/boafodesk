import { promises as dns } from 'node:dns';
import type { NetToolEvent } from '@boafodesk/contracts';
import { firstExecutable, runCommand, type CommandRunner } from '../../shared/command';
import { runStreaming, type StreamRunner } from '../../shared/stream-command';
import { canonicalAddress } from '../../shared/ipv6';
import { cleanText } from '../../shared/text';
import type { HostToolJob, ToolHostEvent, ToolRequest } from '../protocol';
import { lookupDns, type DnsDeps } from './dns-tool';
import { runPing, toolPingCandidates } from './ping-tool';
import { connectPort, runPortCheck, type PortConnector } from './port-check';
import { osLookup, resolveTarget, ToolError, type Lookup, type ResolvedTarget } from './resolve';
import { defaultTrustStore, inspectTls, type TlsDeps } from './tls-tool';
import { runTraceroute, tracerouteCandidates } from './traceroute';

/** A reverse lookup for a trace hop waits at most this long. */
const REVERSE_TIMEOUT_MS = 2_000;

/** What the tools need from the OS. Tests pass fakes. */
export interface ToolProbes {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly run: CommandRunner;
  readonly stream: StreamRunner;
  readonly lookup: Lookup;
  readonly find: (paths: readonly string[]) => Promise<string | null>;
  /** Reverse DNS name of an address, or null. */
  readonly reverse: (address: string) => Promise<string | null>;
  readonly connect: PortConnector;
  readonly dns: DnsDeps;
  readonly tls: TlsDeps;
}

const reverseName = async (address: string): Promise<string | null> => {
  const resolver = new dns.Resolver({ timeout: REVERSE_TIMEOUT_MS, tries: 1 });
  try {
    const names = await resolver.reverse(address);
    return names[0] ?? null;
  } catch {
    // No name is a normal answer for a router.
    return null;
  }
};

let trustStore: string[] | null = null;

export const realToolProbes = (): ToolProbes => ({
  platform: process.platform,
  env: process.env,
  run: runCommand,
  stream: runStreaming,
  lookup: osLookup,
  find: firstExecutable,
  reverse: reverseName,
  connect: connectPort,
  dns: {},
  tls: {
    ca: () => {
      trustStore ??= defaultTrustStore();
      return trustStore;
    },
  },
});

/**
 * The scan-host side of the network tools: runs each job, posts its events
 * to main, and ends every run with exactly one "finished" event. Main
 * enforces the limits; this side only runs what it is given.
 */
export class ToolService {
  private readonly runs = new Map<string, AbortController>();

  constructor(
    private readonly post: (event: ToolHostEvent) => void,
    private readonly probes: ToolProbes,
  ) {}

  handle(request: ToolRequest): void {
    if (request.type === 'tool:cancel') {
      this.runs.get(request.runId)?.abort();
      return;
    }
    if (this.runs.has(request.runId)) return;
    const controller = new AbortController();
    this.runs.set(request.runId, controller);
    void this.run(request.runId, request.job, controller.signal).finally(() =>
      this.runs.delete(request.runId),
    );
  }

  /** Cancels every run. */
  shutdown(): void {
    for (const controller of this.runs.values()) controller.abort();
  }

  private emit(runId: string, event: NetToolEvent): void {
    this.post({ type: 'tool:event', runId, event });
  }

  private async run(runId: string, job: HostToolJob, signal: AbortSignal): Promise<void> {
    const emit = (event: NetToolEvent): void => {
      if (!signal.aborted) this.emit(runId, event);
    };
    try {
      const message = await this.runJob(job, signal, emit);
      if (signal.aborted) throw signal.reason;
      this.emit(
        runId,
        message === null
          ? { type: 'finished', outcome: 'done' }
          : { type: 'finished', outcome: 'error', message },
      );
    } catch (error) {
      if (signal.aborted) {
        this.emit(runId, { type: 'finished', outcome: 'cancelled' });
        return;
      }
      if (!(error instanceof ToolError)) {
        console.error(
          `scan-host: ${job.tool} failed:`,
          error instanceof Error ? error.message : error,
        );
      }
      this.emit(runId, {
        type: 'finished',
        outcome: 'error',
        message:
          error instanceof ToolError
            ? error.message
            : 'The tool stopped because of an internal error.',
      });
    }
  }

  private async resolve(
    job: Extract<HostToolJob, { target: string }>,
    signal: AbortSignal,
    emit: (event: NetToolEvent) => void,
  ): Promise<ResolvedTarget> {
    const target = await resolveTarget(job.target, job.family, signal, this.probes.lookup);
    emit({ type: 'resolved', address: target.address });
    return target;
  }

  /** Runs one job. Resolves with a message when it ended early in a way the user should see. */
  private async runJob(
    job: HostToolJob,
    signal: AbortSignal,
    emit: (event: NetToolEvent) => void,
  ): Promise<string | null> {
    const { probes } = this;
    switch (job.tool) {
      case 'ping': {
        const target = await this.resolve(job, signal, emit);
        const path = await probes.find(
          toolPingCandidates(probes.platform, target.family, probes.env),
        );
        if (path === null) throw new ToolError('No ping command was found on this computer.');
        await runPing(
          target,
          job.count,
          signal,
          { run: probes.run, platform: probes.platform, ping: path },
          (seq, rttMs) => emit({ type: 'ping', seq, rttMs }),
        );
        return null;
      }
      case 'traceroute': {
        const target = await this.resolve(job, signal, emit);
        const path = await probes.find(
          tracerouteCandidates(probes.platform, target.family, probes.env),
        );
        if (path === null) throw new ToolError('No traceroute command was found on this computer.');
        const named = new Set<string>();
        const lookups: Promise<void>[] = [];
        const finished = await runTraceroute(
          target,
          signal,
          { stream: probes.stream, platform: probes.platform, traceroute: path },
          (hop) => {
            emit({ type: 'hop', hop });
            for (const address of hop.addresses) {
              if (named.has(address)) continue;
              named.add(address);
              lookups.push(
                probes.reverse(address).then((name) => {
                  const clean = name === null ? null : cleanText(name, 255);
                  if (clean !== null) emit({ type: 'name', address, name: clean });
                }),
              );
            }
          },
        );
        // Names arrive before "finished"; each lookup has its own time limit.
        await Promise.all(lookups);
        return finished ? null : 'The trace was stopped because it took too long.';
      }
      case 'dns':
        emit({
          type: 'dns',
          result: await lookupDns(job.name, job.type, job.server, signal, probes.dns),
        });
        return null;
      case 'ports': {
        const target = await this.resolve(job, signal, emit);
        await runPortCheck(
          target,
          job.ports,
          signal,
          (result) => emit({ type: 'port', result }),
          probes.connect,
        );
        return null;
      }
      case 'tls': {
        const target = await this.resolve(job, signal, emit);
        // A host name is sent as SNI; an address only with the name the user gave.
        const sni =
          job.serverName ??
          (canonicalAddress(job.target) === null ? job.target.replace(/\.$/, '') : null);
        emit({
          type: 'tls',
          result: await inspectTls(target, job.port, sni, signal, probes.tls),
        });
        return null;
      }
    }
  }
}
