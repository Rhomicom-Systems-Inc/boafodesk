import { z } from 'zod';

/**
 * Shapes for the speed dashboard (M4): full speed tests, the live throughput
 * graph, the scheduler, networks and history. Results never leave the
 * machine except through a CSV file the user exports.
 */

/** Speed test providers. "librespeed" is a server the user runs, set in speed.libreSpeedUrl. */
export const speedProviderIdSchema = z.enum(['cloudflare', 'mlab', 'librespeed']);
export type SpeedProviderId = z.infer<typeof speedProviderIdSchema>;

export const speedProviderInfoSchema = z.object({
  id: speedProviderIdSchema,
  /** True once the user accepted this provider's privacy notice. Tests need it. */
  consented: z.boolean(),
  /** False when the provider cannot run now, e.g. LibreSpeed without a server URL. */
  available: z.boolean(),
});
export type SpeedProviderInfo = z.infer<typeof speedProviderInfoSchema>;

/**
 * A network, identified by a salted hash of the default route's interface
 * kind and gateway MAC address. The raw MAC and gateway address are never
 * stored. "unknown" collects results taken with no identifiable gateway.
 */
export const networkIdSchema = z.string().min(1).max(64);

export const networkKindSchema = z.enum(['wifi', 'ethernet', 'cellular', 'other', 'unknown']);
export type NetworkKind = z.infer<typeof networkKindSchema>;

/** How the user marked a network. "auto" follows detection. */
export const meteredModeSchema = z.enum(['auto', 'yes', 'no']);
export type MeteredMode = z.infer<typeof meteredModeSchema>;

export const speedNetworkSchema = z.object({
  id: networkIdSchema,
  kind: networkKindSchema,
  /** The user's name for it, or null to show the detected label. */
  name: z.string().min(1).max(128).nullable(),
  /** Detected label: the SSID when the OS gives it, otherwise e.g. "Wi-Fi". */
  detectedLabel: z.string().max(128),
  metered: meteredModeSchema,
  /**
   * What detection said when the network was last seen: true, false, or null
   * when the OS could not tell. On macOS this is only a hotspot heuristic.
   */
  detectedMetered: z.boolean().nullable(),
  /** Epoch ms. */
  lastSeenAt: z.number().int().nonnegative(),
});
export type SpeedNetwork = z.infer<typeof speedNetworkSchema>;

export const speedTriggerSchema = z.enum(['manual', 'scheduled']);
export type SpeedTrigger = z.infer<typeof speedTriggerSchema>;

const bitsPerSecond = z.number().nonnegative().nullable();
const milliseconds = z.number().nonnegative().nullable();
const publicIp = z.string().max(64).nullable();

/** One finished test as stored in history. Null fields were not measured. */
export const speedResultSchema = z.object({
  id: z.number().int().positive(),
  /** Epoch ms when the test started. */
  startedAt: z.number().int().nonnegative(),
  provider: speedProviderIdSchema,
  networkId: networkIdSchema,
  trigger: speedTriggerSchema,
  downloadBps: bitsPerSecond,
  uploadBps: bitsPerSecond,
  /** Idle latency. */
  latencyMs: milliseconds,
  jitterMs: milliseconds,
  /** Server label from the provider, e.g. a city or host name. */
  server: z.string().max(256).nullable(),
  /**
   * The public IP address the test used, as the provider saw it. Null when
   * speed.recordPublicIp was off or the provider did not say.
   */
  publicIp: publicIp,
});
export type SpeedResult = z.infer<typeof speedResultSchema>;

export const speedTestPhaseSchema = z.enum([
  'starting',
  'latency',
  'download',
  'upload',
  'done',
  'error',
  'cancelled',
]);
export type SpeedTestPhase = z.infer<typeof speedTestPhaseSchema>;

/** Progress of the running test. Sent to every window as speed:test. */
export const speedTestStatusSchema = z.object({
  testId: z.string().min(1).max(128),
  provider: speedProviderIdSchema,
  trigger: speedTriggerSchema,
  phase: speedTestPhaseSchema,
  /** 0 to 1 across the whole test. */
  progress: z.number().min(0).max(1),
  /** Values measured so far. */
  downloadBps: bitsPerSecond,
  uploadBps: bitsPerSecond,
  latencyMs: milliseconds,
  /** Set when phase is "error": a message safe to show. */
  message: z.string().max(1024).optional(),
  /** Set when phase is "done". */
  resultId: z.number().int().positive().optional(),
});
export type SpeedTestStatus = z.infer<typeof speedTestStatusSchema>;

/** One second of traffic on all active interfaces, from OS counters. */
export const liveSampleSchema = z.object({
  /** Epoch ms at the end of the second. */
  t: z.number().int().nonnegative(),
  rxBps: z.number().nonnegative(),
  txBps: z.number().nonnegative(),
});
export type LiveSample = z.infer<typeof liveSampleSchema>;

export const schedulerSkipReasonSchema = z.enum([
  /** On battery and speed.skipOnBattery is on. */
  'battery',
  /** On a metered network and speed.skipOnMetered is on. */
  'metered',
  /** The provider's privacy notice was not accepted. */
  'no-consent',
  /** The provider cannot run, e.g. no LibreSpeed URL. */
  'unavailable',
  /** Another test was running. */
  'busy',
  'offline',
]);
export type SchedulerSkipReason = z.infer<typeof schedulerSkipReasonSchema>;

export const schedulerStatusSchema = z.object({
  /** False when speed.scheduleMinutes is 0. */
  enabled: z.boolean(),
  /** Epoch ms of the next attempt, or null when disabled. */
  nextRunAt: z.number().int().nonnegative().nullable(),
  /** Epoch ms of the last scheduled test that ran. */
  lastRunAt: z.number().int().nonnegative().nullable(),
  lastSkip: z
    .object({ at: z.number().int().nonnegative(), reason: schedulerSkipReasonSchema })
    .nullable(),
});
export type SchedulerStatus = z.infer<typeof schedulerStatusSchema>;

export const historyRangeSchema = z.enum(['24h', '7d', '30d', '1y']);
export type HistoryRange = z.infer<typeof historyRangeSchema>;

/** Which results a history query or CSV export covers. networkId null means every network. */
export const historyQuerySchema = z.object({
  range: historyRangeSchema,
  networkId: networkIdSchema.nullable(),
});
export type HistoryQuery = z.infer<typeof historyQuerySchema>;

/**
 * History as columns, oldest first, ready for a chart. Every array has one
 * entry per result. Columns keep large ranges (about 9,000 results a year)
 * small to send and fast to draw.
 */
export const speedHistorySchema = z.object({
  id: z.array(z.number().int().positive()),
  startedAt: z.array(z.number().int().nonnegative()),
  provider: z.array(speedProviderIdSchema),
  networkId: z.array(networkIdSchema),
  trigger: z.array(speedTriggerSchema),
  downloadBps: z.array(bitsPerSecond),
  uploadBps: z.array(bitsPerSecond),
  latencyMs: z.array(milliseconds),
  jitterMs: z.array(milliseconds),
  server: z.array(z.string().max(256).nullable()),
  publicIp: z.array(publicIp),
});
export type SpeedHistory = z.infer<typeof speedHistorySchema>;

/** Tab kind id of the dashboard. */
export const DASHBOARD_TAB_KIND = 'dashboard';
