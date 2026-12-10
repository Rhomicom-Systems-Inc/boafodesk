import { randomUUID } from 'node:crypto';
import {
  FULL_SCAN_MAX_ADDRESSES,
  SCAN_MAX_PORT_PROBES,
  UserFacingError,
  type EventChannel,
  type EventPayload,
  type MainRegistry,
  type ScanHost,
  type ScanRequest,
  type ScanSource,
  type ScanStatus,
  type SettingDefinition,
  type TargetScope,
} from '@boafodesk/contracts';
import type { FoundHost, ScanJob } from '../host/protocol';
import { formatIpv4, parseIpv4 } from '../shared/ipv4';
import { maxConcurrencySetting, maxRateSetting } from '../settings';
import { writeFileAtomic } from './atomic-write';
import { defaultCsvName, hostsToCsv } from './csv';
import { diffScans } from './diff';
import { OuiService, type Fetch } from './oui';
import { profilePorts, toOpenPorts } from './ports';
import type { ScanEventListener, ScanHostLink } from './scan-host-client';
import { netscanMigrations, ScanStore } from './store';
import {
  broadcastAddresses,
  linkSubnets,
  localSubnets,
  scopeSubnets,
  type DefaultRoute,
  type InterfaceTable,
} from './subnets';
import { checkTarget, classifyScope, expandRanges, parseTarget } from './targets';
import { wake, type SendBroadcast } from './wol';

/** What a confirmation dialog says. English: main has no translations. */
export interface ConfirmPrompt {
  readonly message: string;
  readonly detail: string;
  readonly confirmLabel: string;
}

export interface NetscanMainDeps {
  /** Creates the link to scan-host. Called once, on the first scan. */
  readonly createScanHost: () => ScanHostLink;
  /** Ids of every open window, for events sent to all of them. */
  windowIds(): readonly number[];
  /** os.networkInterfaces(). */
  interfaces(): InterfaceTable;
  defaultRoute(table: InterfaceTable): Promise<DefaultRoute>;
  /** Asks the user on the window. True when they agreed. */
  confirm(windowId: number, prompt: ConfirmPrompt): Promise<boolean>;
  /** Asks where to save the CSV, attached to the window. Null if cancelled. */
  saveCsvPath(windowId: number, defaultName: string): Promise<string | null>;
  /** Folder for the vendor list, in user data. */
  ouiDir(): string;
  readonly fetch: Fetch;
  readonly now?: () => number;
  readonly timers?: {
    set(callback: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
  readonly newId?: () => string;
  readonly writeFile?: (path: string, data: string) => Promise<void>;
  readonly sendBroadcast?: SendBroadcast;
}

/** Hosts and progress go to the windows at most this often. */
export const SEND_INTERVAL_MS = 250;

const realTimers = {
  set: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clear: (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface CurrentScan {
  status: ScanStatus;
  readonly hosts: Map<number, ScanHost>;
  readonly addresses: ReadonlySet<number>;
  running: boolean;
}

export interface NetscanMain {
  shutdown(): Promise<void>;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const sortedHosts = (hosts: Map<number, ScanHost>): ScanHost[] =>
  [...hosts.entries()].sort((a, b) => a[0] - b[0]).map(([, host]) => host);

/** Registers the scanner:* handlers, migrations and the scan-host link. */
export function registerNetscanMain(registry: MainRegistry, deps: NetscanMainDeps): NetscanMain {
  registry.registerMigrations('netscan', netscanMigrations);

  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  const newId = deps.newId ?? randomUUID;
  const writeFile = deps.writeFile ?? writeFileAtomic;

  let storeInstance: ScanStore | null = null;
  const store = (): ScanStore => {
    storeInstance ??= new ScanStore(registry.service('database'));
    return storeInstance;
  };

  const setting = <T>(definition: SettingDefinition<T>): T => {
    const parsed = definition.schema.safeParse(
      registry.service('settings').get<unknown>(definition.key),
    );
    return parsed.success ? parsed.data : definition.defaultValue;
  };

  const broadcast = <C extends EventChannel>(channel: C, payload: EventPayload<C>): void => {
    for (const windowId of deps.windowIds()) registry.send(windowId, channel, payload);
  };

  const oui = new OuiService({
    dir: () => deps.ouiDir(),
    fetch: deps.fetch,
    now,
    onStatus: (status) => broadcast('scanner:oui', status),
  });

  let host: ScanHostLink | null = null;
  let current: CurrentScan | null = null;
  let starting = false;
  let stopped = false;

  // ---- batched events ----
  const pending = new Map<number, ScanHost>();
  let flushTimer: unknown = null;
  const flush = (): void => {
    if (flushTimer !== null) timers.clear(flushTimer);
    flushTimer = null;
    if (!current) return;
    if (pending.size > 0) {
      broadcast('scanner:hosts', { scanId: current.status.scanId, hosts: sortedHosts(pending) });
      pending.clear();
    }
    broadcast('scanner:progress', current.status);
  };
  const scheduleFlush = (): void => {
    flushTimer ??= timers.set(flush, SEND_INTERVAL_MS);
  };

  /** Builds the host the windows see from what scan-host found, parsed values only. */
  const toScanHost = (found: FoundHost): ScanHost => ({
    ip: formatIpv4(found.ip),
    alive: true,
    rttMs: found.rttMs,
    mac: found.mac,
    vendor: oui.vendor(found.mac),
    reverseDns: found.reverseDns,
    mdnsName: found.mdnsName,
    netbiosName: found.netbiosName,
    openPorts: found.openPorts === null ? null : toOpenPorts(found.openPorts),
  });

  const listener =
    (scan: CurrentScan): ScanEventListener =>
    (event) => {
      if (current !== scan) return;
      const status = scan.status;
      if (event.type === 'hosts') {
        for (const found of event.hosts) {
          // Only addresses of this scan's target; anything else is dropped.
          if (!scan.addresses.has(found.ip)) continue;
          const built = toScanHost(found);
          scan.hosts.set(found.ip, built);
          pending.set(found.ip, built);
        }
        scan.status = { ...status, hostsAlive: scan.hosts.size };
        scheduleFlush();
        return;
      }
      if (event.type === 'progress') {
        scan.status = {
          ...status,
          phase: event.phase,
          done: Math.min(event.done, event.total),
          total: event.total,
          permissionDenied: event.permissionDenied,
          hostsAlive: scan.hosts.size,
        };
        if (event.phase !== status.phase) flush();
        else scheduleFlush();
        return;
      }
      scan.running = false;
      scan.status = {
        ...status,
        phase:
          event.outcome === 'done' ? 'done' : event.outcome === 'cancelled' ? 'cancelled' : 'error',
        hostsAlive: scan.hosts.size,
        ...(event.outcome === 'error'
          ? { message: (event.message ?? 'The scan failed.').slice(0, 1024) }
          : {}),
      };
      flush();
    };

  const confirmScan = async (
    windowId: number,
    request: ScanRequest,
    scope: TargetScope,
    count: number,
  ): Promise<boolean> => {
    if (scope === 'public') {
      const agreed = await deps.confirm(windowId, {
        message: 'Scan public internet addresses?',
        detail:
          `The target "${request.target.slice(0, 200)}" includes ${count === 1 ? 'an address' : 'addresses'} ` +
          'outside your local and private networks. Only scan networks you own or are allowed to test.',
        confirmLabel: 'Scan',
      });
      if (!agreed) return false;
    }
    if (request.ports.kind === 'full') {
      return deps.confirm(windowId, {
        message: 'Check all 65,535 ports?',
        detail:
          'A full port scan sends many connection attempts to each host and can take a long time. ' +
          'Only scan devices you own or are allowed to test.',
        confirmLabel: 'Scan all ports',
      });
    }
    return true;
  };

  const startScan = async (
    request: ScanRequest,
    windowId: number,
  ): Promise<{ scanId: string } | null> => {
    if (stopped) throw new UserFacingError('The app is closing');
    if (starting || current?.running) throw new UserFacingError('A scan is already running');
    const parsed = parseTarget(request.target);
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    const ports = profilePorts(request.ports);
    if (!ports.ok) throw new UserFacingError(ports.error);
    if (request.ports.kind === 'full' && parsed.count > FULL_SCAN_MAX_ADDRESSES) {
      throw new UserFacingError(
        `A full port scan covers at most ${FULL_SCAN_MAX_ADDRESSES} addresses.`,
      );
    }
    starting = true;
    try {
      const table = deps.interfaces();
      const scope = classifyScope(parsed.ranges, scopeSubnets(table));
      if (!(await confirmScan(windowId, request, scope, parsed.count))) return null;
      if (stopped) throw new UserFacingError('The app is closing');
      const route = await deps.defaultRoute(table);
      const addresses = expandRanges(parsed.ranges);
      const job: ScanJob = {
        addresses,
        ports: ports.ports,
        resolveNames: request.resolveNames,
        maxConcurrency: setting(maxConcurrencySetting),
        maxRatePerSecond: setting(maxRateSetting),
        maxPortProbes: SCAN_MAX_PORT_PROBES,
        linkSubnets: linkSubnets(table).map((subnet) => ({ ...subnet })),
        gateway: route.gateway,
      };
      const scanId = newId();
      const scan: CurrentScan = {
        status: {
          scanId,
          request,
          phase: 'discovery',
          done: 0,
          total: addresses.length,
          hostsAlive: 0,
          startedAt: now(),
          permissionDenied: false,
        },
        hosts: new Map(),
        addresses: new Set(addresses),
        running: true,
      };
      host ??= deps.createScanHost();
      pending.clear();
      current = scan;
      try {
        host.start(scanId, job, listener(scan));
      } catch (error) {
        scan.running = false;
        scan.status = {
          ...scan.status,
          phase: 'error',
          message:
            error instanceof Error ? error.message.slice(0, 1024) : 'The scan could not start.',
        };
        flush();
        throw error;
      }
      flush();
      return { scanId };
    } finally {
      starting = false;
    }
  };

  const hostsOf = (source: ScanSource): { hosts: ScanHost[]; startedAt: number } => {
    if ('savedId' in source) {
      const saved = store().get(source.savedId);
      if (!saved) throw new Error('Unknown saved scan');
      return { hosts: saved.hosts, startedAt: saved.startedAt };
    }
    if (!current || current.status.scanId !== source.scanId) throw new Error('Unknown scan');
    return { hosts: sortedHosts(current.hosts), startedAt: current.status.startedAt };
  };

  registry.onReady(() => {
    void oui.load();
  });

  const shutdown = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (flushTimer !== null) timers.clear(flushTimer);
    flushTimer = null;
    if (host) await host.stop();
  };
  registry.onShutdown(shutdown);

  registry.handle('scanner:subnets', async () => {
    const table = deps.interfaces();
    return localSubnets(table, await deps.defaultRoute(table));
  });

  registry.handle('scanner:targets:check', ({ target }) =>
    checkTarget(target, scopeSubnets(deps.interfaces())),
  );

  registry.handle('scanner:start', (request, sender) => startScan(request, sender.windowId));

  registry.handle('scanner:cancel', ({ scanId }) => {
    if (current?.running && current.status.scanId === scanId) host?.cancel(scanId);
  });

  registry.handle('scanner:current', () =>
    current ? { status: current.status, hosts: sortedHosts(current.hosts) } : null,
  );

  registry.handle('scanner:saved:list', () => store().list());

  registry.handle('scanner:saved:get', ({ id }) => {
    const saved = store().get(id);
    if (!saved) throw new Error('Unknown saved scan');
    return saved;
  });

  registry.handle('scanner:saved:save', ({ scanId, name }) => {
    if (!current || current.status.scanId !== scanId) throw new Error('Unknown scan');
    if (current.running) throw new UserFacingError('The scan is still running');
    const trimmed = name.trim();
    if (trimmed === '') throw new UserFacingError('Enter a name');
    const summary = store().save({
      name: trimmed,
      target: current.status.request.target,
      startedAt: current.status.startedAt,
      hosts: sortedHosts(current.hosts),
    });
    broadcast('scanner:savedChanged', {});
    return summary;
  });

  registry.handle('scanner:saved:rename', ({ id, name }) => {
    const trimmed = name.trim();
    if (trimmed === '') throw new UserFacingError('Enter a name');
    const summary = store().rename(id, trimmed);
    if (!summary) throw new Error('Unknown saved scan');
    broadcast('scanner:savedChanged', {});
    return summary;
  });

  registry.handle('scanner:saved:delete', ({ id }) => {
    if (!store().delete(id)) throw new Error('Unknown saved scan');
    broadcast('scanner:savedChanged', {});
  });

  registry.handle('scanner:diff', ({ before, after }) =>
    diffScans(hostsOf(before).hosts, hostsOf(after).hosts),
  );

  registry.handle('scanner:export', async (source, sender) => {
    const { hosts, startedAt } = hostsOf(source);
    const path = await deps.saveCsvPath(sender.windowId, defaultCsvName(new Date(startedAt)));
    if (path === null) return { path: null };
    try {
      await writeFile(path, hostsToCsv(hosts));
    } catch (error) {
      throw new UserFacingError(messageOf(error));
    }
    return { path };
  });

  registry.handle('scanner:wake', async ({ mac, broadcast: target }) => {
    const address = target === undefined ? null : parseIpv4(target);
    if (target !== undefined && address === null) throw new UserFacingError('Not an IPv4 address');
    try {
      await wake(mac, address, broadcastAddresses(deps.interfaces()), deps.sendBroadcast);
    } catch (error) {
      throw new UserFacingError(messageOf(error));
    }
  });

  registry.handle('scanner:oui:status', () => oui.status());

  registry.handle('scanner:oui:download', () => oui.download());

  return { shutdown };
}
