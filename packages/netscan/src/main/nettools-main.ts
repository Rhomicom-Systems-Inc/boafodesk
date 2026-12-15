import {
  NET_TOOLS_MAX_PORTS,
  NET_TOOLS_MAX_RUNS,
  UserFacingError,
  type MainRegistry,
  type NetToolJob,
  type NetToolsCapabilities,
} from '@boafodesk/contracts';
import type { HostToolJob } from '../host/protocol';
import { toolPingCandidates } from '../host/tools/ping-tool';
import { tracerouteCandidates } from '../host/tools/traceroute';
import { parsePortList } from '../shared/port-list';
import type { ToolHostLink } from './tool-host-client';

/** Most runs one window may have at once, inside the app-wide NET_TOOLS_MAX_RUNS. */
export const MAX_RUNS_PER_WINDOW = 4;
/** Most runs one window may start in a minute, so the tools cannot become a range scan. */
export const MAX_STARTS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;

export interface NetToolsMainDeps {
  /** Creates the link to the tools' scan-host instance. Called once, on the first run. */
  readonly createToolHost: () => ToolHostLink;
  /** Ids of every open window. */
  windowIds(): readonly number[];
  /** Calls the listener with a window id when its page is gone: closed, reloaded or crashed. */
  onWindowGone(listener: (windowId: number) => void): void;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  /** The first of the paths that can be run, or null. */
  find(paths: readonly string[]): Promise<string | null>;
  isFlatpak(): boolean;
  readonly now?: () => number;
}

interface Run {
  readonly windowId: number;
  readonly tool: NetToolJob['tool'];
}

/** The renderer's job as scan-host takes it, with the port list parsed. Throws a message for the user. */
export function toHostJob(job: NetToolJob): HostToolJob {
  if (job.tool !== 'ports') return job;
  const parsed = parsePortList(job.ports);
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  if (parsed.ports.length > NET_TOOLS_MAX_PORTS) {
    throw new UserFacingError(`A port check covers at most ${NET_TOOLS_MAX_PORTS} ports.`);
  }
  return { ...job, ports: parsed.ports };
}

export interface NetToolsMain {
  shutdown(): Promise<void>;
}

/** Registers the nettools:* handlers. */
export function registerNetToolsMain(registry: MainRegistry, deps: NetToolsMainDeps): NetToolsMain {
  const now = deps.now ?? Date.now;
  const runs = new Map<string, Run>();
  const starts = new Map<number, number[]>();
  let host: ToolHostLink | null = null;
  let stopped = false;

  const cancelWindow = (windowId: number): void => {
    // The start history stays, so a reload does not reset the rate limit.
    for (const [runId, run] of runs) if (run.windowId === windowId) host?.cancel(runId);
  };
  deps.onWindowGone(cancelWindow);

  const startRun = (runId: string, job: NetToolJob, windowId: number): void => {
    if (stopped) throw new UserFacingError('The app is closing');
    if (runs.has(runId)) throw new Error('The run id is in use');
    const hostJob = toHostJob(job);
    if (runs.size >= NET_TOOLS_MAX_RUNS) {
      throw new UserFacingError('Too many network tools are running. Stop one and try again.');
    }
    const own = [...runs.values()].filter((run) => run.windowId === windowId);
    if (own.length >= MAX_RUNS_PER_WINDOW) {
      throw new UserFacingError('Too many network tools are running in this window.');
    }
    if (job.tool === 'traceroute' && [...runs.values()].some((run) => run.tool === 'traceroute')) {
      throw new UserFacingError('A trace is already running. Only one runs at a time.');
    }
    const open = deps.windowIds();
    for (const id of starts.keys()) if (!open.includes(id)) starts.delete(id);
    const at = now();
    const recent = (starts.get(windowId) ?? []).filter((time) => at - time < MINUTE_MS);
    if (recent.length >= MAX_STARTS_PER_MINUTE) {
      throw new UserFacingError('Too many tools were started in the last minute. Wait a moment.');
    }
    recent.push(at);
    starts.set(windowId, recent);

    host ??= deps.createToolHost();
    runs.set(runId, { windowId, tool: job.tool });
    try {
      host.start(runId, hostJob, (event) => {
        if (event.type === 'finished') runs.delete(runId);
        if (!deps.windowIds().includes(windowId)) {
          // The window closed without telling us: stop sending to it.
          if (event.type !== 'finished') host?.cancel(runId);
          return;
        }
        registry.send(windowId, 'nettools:event', { runId, event });
      });
    } catch (error) {
      runs.delete(runId);
      throw new UserFacingError(
        error instanceof Error ? error.message.slice(0, 512) : 'The tool could not start.',
      );
    }
  };

  registry.handle('nettools:capabilities', async (): Promise<NetToolsCapabilities> => {
    const [ping, traceroute] = await Promise.all([
      deps.find(toolPingCandidates(deps.platform, 4, deps.env)),
      deps.find(tracerouteCandidates(deps.platform, 4, deps.env)),
    ]);
    return {
      ping: ping !== null,
      traceroute: traceroute !== null ? 'available' : deps.isFlatpak() ? 'hidden' : 'missing',
    };
  });

  registry.handle('nettools:start', ({ runId, job }, sender) =>
    startRun(runId, job, sender.windowId),
  );

  registry.handle('nettools:cancel', ({ runId }, sender) => {
    if (runs.get(runId)?.windowId === sender.windowId) host?.cancel(runId);
  });

  const shutdown = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (host) await host.stop();
  };
  registry.onShutdown(shutdown);
  return { shutdown };
}
