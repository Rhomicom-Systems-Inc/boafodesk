import type {
  ConfigOptions,
  MeasurementConfig,
  MeasurementType,
  Results,
} from '@cloudflare/speedtest';
import {
  abortError,
  cleanNumber,
  cleanRate,
  SafeError,
  type ProviderProgress,
  type ProviderResult,
  type RunnerPhase,
  type SpeedProvider,
} from './types';

export const CLOUDFLARE_SERVER = 'speed.cloudflare.com';
export const CLOUDFLARE_FAILED = 'Could not reach the Cloudflare speed test server.';
/** Failed requests tolerated before the test is given up. */
export const CLOUDFLARE_MAX_ERRORS = 3;

/**
 * Our own sequence: idle latency first, then download rounds of growing size,
 * then upload rounds. The library stops adding rounds of a kind once one
 * request takes long enough. No packet-loss step, so no TURN server is used.
 */
export const CLOUDFLARE_MEASUREMENTS: MeasurementConfig[] = [
  { type: 'latency', numPackets: 20 },
  { type: 'download', bytes: 1e5, count: 1, bypassMinDuration: true },
  { type: 'download', bytes: 1e5, count: 8 },
  { type: 'download', bytes: 1e6, count: 6 },
  { type: 'download', bytes: 1e7, count: 4 },
  { type: 'download', bytes: 25e6, count: 3 },
  { type: 'download', bytes: 1e8, count: 2 },
  { type: 'upload', bytes: 1e5, count: 8 },
  { type: 'upload', bytes: 1e6, count: 6 },
  { type: 'upload', bytes: 1e7, count: 4 },
  { type: 'upload', bytes: 25e6, count: 3 },
  { type: 'upload', bytes: 5e7, count: 2 },
];

/**
 * Logging and TURN are off: results stay on this machine (decision 0012,
 * item 5), and the page asks Cloudflare for nothing but test traffic.
 */
export const CLOUDFLARE_CONFIG: ConfigOptions = {
  autoStart: false,
  measurements: CLOUDFLARE_MEASUREMENTS,
  logMeasurementApiUrl: null,
  logAimApiUrl: null,
  turnServerUri: null,
  turnServerCredsApiUrl: null,
  turnServerUser: null,
  turnServerPass: null,
  includeCredentials: false,
  // Ends with the results so far, well before main's own limit on a test.
  abortTestDuration: 90_000,
};

/** The parts of the library's engine this provider uses. */
export interface CloudflareEngine {
  readonly results: Results;
  onResultsChange: (payload: { type: MeasurementType }) => void;
  onPhaseChange: (payload: { measurementId: number; measurement: MeasurementConfig }) => void;
  onFinish: (results: Results) => void;
  onError: (message: string, status?: number) => void;
  play(): void;
  pause(): void;
}

export type CloudflareEngineFactory = (config: ConfigOptions) => CloudflareEngine;

function phaseOf(measurement: MeasurementConfig): RunnerPhase {
  return measurement.type === 'download' || measurement.type === 'upload'
    ? measurement.type
    : 'latency';
}

/** Cloudflare's speed test, run by its library. */
export function createCloudflareProvider(createEngine: CloudflareEngineFactory): SpeedProvider {
  return {
    run(onProgress: (progress: ProviderProgress) => void, signal: AbortSignal) {
      return new Promise<ProviderResult>((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        const engine = createEngine(CLOUDFLARE_CONFIG);
        let phase: RunnerPhase = 'latency';
        let step = 0;
        let errors = 0;
        let settled = false;

        const settle = (outcome: { result: ProviderResult } | { error: Error }): void => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          if ('error' in outcome) {
            try {
              engine.pause();
            } catch {
              // The engine may already be stopped; the outcome stands.
            }
            reject(outcome.error);
          } else {
            resolve(outcome.result);
          }
        };
        const onAbort = (): void => settle({ error: abortError() });
        signal.addEventListener('abort', onAbort, { once: true });

        const report = (): void => {
          if (settled) return;
          const results = engine.results;
          onProgress({
            phase,
            progress: step / CLOUDFLARE_MEASUREMENTS.length,
            downloadBps: cleanRate(results.getDownloadBandwidth()),
            uploadBps: cleanRate(results.getUploadBandwidth()),
            latencyMs: cleanNumber(results.getUnloadedLatency()),
          });
        };

        engine.onPhaseChange = ({ measurementId, measurement }) => {
          phase = phaseOf(measurement);
          step = measurementId;
          report();
        };
        engine.onResultsChange = () => report();
        engine.onError = () => {
          errors += 1;
          if (errors >= CLOUDFLARE_MAX_ERRORS) settle({ error: new SafeError(CLOUDFLARE_FAILED) });
        };
        engine.onFinish = (results) => {
          const downloadBps = cleanRate(results.getDownloadBandwidth());
          const uploadBps = cleanRate(results.getUploadBandwidth());
          if (downloadBps === null && uploadBps === null) {
            settle({ error: new SafeError(CLOUDFLARE_FAILED) });
            return;
          }
          settle({
            result: {
              downloadBps,
              uploadBps,
              latencyMs: cleanNumber(results.getUnloadedLatency()),
              jitterMs: cleanNumber(results.getUnloadedJitter()),
              server: CLOUDFLARE_SERVER,
            },
          });
        };
        engine.play();
      });
    },
  };
}
