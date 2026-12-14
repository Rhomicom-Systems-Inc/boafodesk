import { randomUUID } from 'node:crypto';
import type {
  EventChannel,
  EventPayload,
  MainRegistry,
  SchedulerSkipReason,
  SettingDefinition,
  SpeedProviderId,
  SpeedProviderInfo,
} from '@boafodesk/contracts';
import { speedProviderIdSchema } from '@boafodesk/contracts';
import {
  dashboardOnStartupSetting,
  libreSpeedUrlSetting,
  providerSetting,
  recordPublicIpSetting,
  scheduleMinutesSetting,
  skipOnBatterySetting,
  skipOnMeteredSetting,
  speedSettings,
} from '../settings';
import { writeFileAtomic } from './atomic-write';
import { defaultCsvName, resultsToCsv } from './csv';
import { LiveFeed } from './live';
import type { CreateNetHost, NetHostLink } from './net-host-client';
import { isMetered, NetworkTracker } from './networks';
import type { SpeedTestRunner } from './runner-api';
import { realTimers, Scheduler, type Timers } from './scheduler';
import { speedMigrations, SpeedStore, UNKNOWN_NETWORK_ID, type NewResult } from './store';
import { TestRuns } from './test-runs';

export interface SpeedMainDeps {
  /** Creates the runner for full tests. Called once, on the first test. */
  readonly createRunner: () => SpeedTestRunner;
  /** Starts the link to net-host. Called once, on first use. */
  readonly createNetHost: CreateNetHost;
  /** Ids of every open window, for events sent to all of them. */
  windowIds(): readonly number[];
  /** Calls `listener` with the id of each window that closes. */
  onWindowClosed(listener: (windowId: number) => void): void;
  /** Asks where to save the CSV, attached to the window. Null if cancelled. */
  saveCsvPath(windowId: number, defaultName: string): Promise<string | null>;
  /** Electron powerMonitor.isOnBatteryPower(). */
  isOnBatteryPower(): boolean;
  readonly now?: () => number;
  readonly timers?: Timers;
  readonly newId?: () => string;
  readonly writeFile?: (path: string, data: string) => Promise<void>;
}

/** How often the network is probed while a window shows live data. */
export const LIVE_PROBE_INTERVAL_MS = 3 * 60_000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60_000;

export interface SpeedMain {
  /** Stops timers, the running test, the runner and net-host. Also registered with onShutdown. */
  shutdown(): Promise<void>;
}

/** Registers the speed:* handlers, settings, migrations, the scheduler and net-host. */
export function registerSpeedMain(registry: MainRegistry, deps: SpeedMainDeps): SpeedMain {
  for (const setting of speedSettings) registry.registerSetting(setting);
  registry.registerMigrations('speed', speedMigrations);

  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  const newId = deps.newId ?? randomUUID;
  const writeFile = deps.writeFile ?? writeFileAtomic;

  // The database is provided after every module registered, so look it up on use.
  let storeInstance: SpeedStore | null = null;
  const store = (): SpeedStore => {
    storeInstance ??= new SpeedStore(registry.service('database'));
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

  let host: NetHostLink | null = null;
  const netHost = (): NetHostLink => {
    host ??= deps.createNetHost((samples) => live.add(samples));
    return host;
  };

  let runner: SpeedTestRunner | null = null;

  const networks = new NetworkTracker({
    store,
    probe: () => netHost().probe(),
    now,
    onChange: () => broadcast('speed:networksChanged', {}),
  });

  let probeTimer: unknown = null;
  const probeWhileLive = (): void => {
    probeTimer = timers.set(() => {
      void networks.refresh();
      probeWhileLive();
    }, LIVE_PROBE_INTERVAL_MS);
  };
  const stopLiveProbes = (): void => {
    if (probeTimer !== null) timers.clear(probeTimer);
    probeTimer = null;
  };

  const live = new LiveFeed({
    now,
    newId,
    setActive(active) {
      netHost().setSampling(active);
      stopLiveProbes();
      if (active) {
        void networks.refresh();
        probeWhileLive();
      }
    },
    send: (windowId, samples) => registry.send(windowId, 'speed:live', { samples }),
  });
  deps.onWindowClosed((windowId) => live.windowClosed(windowId));

  const isAvailable = (provider: SpeedProviderId): boolean =>
    provider !== 'librespeed' || setting(libreSpeedUrlSetting) !== '';

  /** The id to store a result under. Falls back to the last known network, then "unknown". */
  const currentNetworkId = async (): Promise<string> => {
    const outcome = await networks.refresh();
    if (outcome) return outcome.network.id;
    if (outcome === undefined && networks.currentId) return networks.currentId;
    return UNKNOWN_NETWORK_ID;
  };

  const saveResult = (result: NewResult) => {
    const db = store();
    if (!db.network(result.networkId)) {
      // A result without a probe (offline or a failed probe) still needs a network to list.
      db.seeNetwork({
        id: result.networkId,
        kind: 'unknown',
        ssid: null,
        detectedMetered: null,
        at: result.startedAt,
      });
      broadcast('speed:networksChanged', {});
    }
    return db.addResult(result);
  };

  const tests = new TestRuns({
    runner: () => {
      runner ??= deps.createRunner();
      return runner;
    },
    newId,
    now,
    libreSpeedUrl: () => setting(libreSpeedUrlSetting),
    recordPublicIp: () => setting(recordPublicIpSetting),
    networkId: currentNetworkId,
    save: saveResult,
    onStatus: (status) => broadcast('speed:test', status),
    onResult: (result) => broadcast('speed:result', { result }),
  });

  /** Checks in the order of cheapest first; the network probe runs commands. */
  const attemptScheduled = async (): Promise<SchedulerSkipReason | null> => {
    const provider = setting(providerSetting);
    if (setting(skipOnBatterySetting) && deps.isOnBatteryPower()) return 'battery';
    if (!store().hasConsent(provider)) return 'no-consent';
    if (!isAvailable(provider)) return 'unavailable';
    if (tests.busy) return 'busy';
    const outcome = await networks.refresh();
    if (outcome === null) return 'offline';
    // After a failed probe, the last network seen decides.
    const lastId = networks.currentId;
    const network = outcome ? outcome.network : lastId ? store().network(lastId) : null;
    if (network && setting(skipOnMeteredSetting) && isMetered(network)) return 'metered';
    if (tests.busy) return 'busy';
    const networkId = network?.id ?? UNKNOWN_NETWORK_ID;
    tests.start(provider, 'scheduled', networkId);
    return null;
  };

  const scheduler = new Scheduler({
    now,
    timers,
    intervalMinutes: () => setting(scheduleMinutesSetting),
    attempt: attemptScheduled,
    onStatus: (status) => broadcast('speed:scheduler', status),
  });

  let pruneTimer: unknown = null;
  const prune = (): void => {
    try {
      store().prune(now());
    } catch (error) {
      console.error(
        'speed: pruning old results failed:',
        error instanceof Error ? error.message : error,
      );
    }
  };
  const pruneDaily = (): void => {
    pruneTimer = timers.set(() => {
      prune();
      pruneDaily();
    }, PRUNE_INTERVAL_MS);
  };

  let startupAnswered = false;
  let stopped = false;

  registry.onReady(() => {
    prune();
    pruneDaily();
    void networks.refresh();
    registry.service('settings').onChange(scheduleMinutesSetting.key, () => scheduler.reschedule());
    scheduler.start();
  });

  const shutdown = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    scheduler.stop();
    stopLiveProbes();
    if (pruneTimer !== null) timers.clear(pruneTimer);
    live.clear();
    tests.cancelAll();
    const closing: Promise<void>[] = [];
    if (runner) closing.push(runner.dispose());
    if (host) closing.push(host.stop());
    const results = await Promise.allSettled(closing);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error(
          'speed: shutdown step failed:',
          result.reason instanceof Error ? result.reason.message : result.reason,
        );
      }
    }
  };
  registry.onShutdown(shutdown);

  registry.handle('speed:providers', () =>
    speedProviderIdSchema.options.map((id): SpeedProviderInfo => ({
      id,
      consented: store().hasConsent(id),
      available: isAvailable(id),
    })),
  );

  registry.handle('speed:consent', ({ provider }) => {
    store().addConsent(provider, now());
  });

  registry.handle('speed:test:start', ({ provider }) => {
    if (!store().hasConsent(provider)) throw new Error('The provider notice was not accepted');
    if (!isAvailable(provider)) throw new Error('The provider is not available');
    if (tests.busy) throw new Error('A speed test is already running');
    return { testId: tests.start(provider, 'manual') };
  });

  registry.handle('speed:test:cancel', ({ testId }) => {
    tests.cancel(testId);
  });

  registry.handle('speed:test:current', () => tests.status());

  registry.handle('speed:live:subscribe', (_request, sender) => live.subscribe(sender.windowId));

  registry.handle('speed:live:unsubscribe', ({ subscriptionId }, sender) => {
    live.unsubscribe(subscriptionId, sender.windowId);
  });

  registry.handle('speed:history', (query) => store().history(query, now()));

  registry.handle('speed:export', async (query, sender) => {
    const at = now();
    const path = await deps.saveCsvPath(sender.windowId, defaultCsvName(new Date(at)));
    if (path === null) return { path: null };
    const db = store();
    await writeFile(path, resultsToCsv(db.results(query, at), db.networks()));
    return { path };
  });

  registry.handle('speed:networks:list', () => ({
    networks: store().networks(),
    currentId: networks.currentId,
  }));

  registry.handle('speed:networks:update', ({ id, name, metered }) => {
    const updated = store().updateNetwork(id, { name, metered });
    if (!updated) throw new Error('Unknown network');
    broadcast('speed:networksChanged', {});
    return updated;
  });

  registry.handle('speed:networks:merge', ({ from, into }) => {
    const error = store().mergeNetworks(from, into);
    if (error === 'same') throw new Error('Cannot merge a network into itself');
    if (error === 'not-found') throw new Error('Unknown network');
    broadcast('speed:networksChanged', {});
  });

  registry.handle('speed:scheduler:status', () => scheduler.status());

  registry.handle('speed:startup', () => {
    const first = !startupAnswered;
    startupAnswered = true;
    return { openDashboard: first && setting(dashboardOnStartupSetting) };
  });

  return { shutdown };
}
