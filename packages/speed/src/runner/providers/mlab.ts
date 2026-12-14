import {
  abortError,
  cleanNumber,
  cleanRate,
  ipFromHostPort,
  SafeError,
  type ProviderProgress,
  type ProviderResult,
  type SpeedProvider,
} from './types';

export const MLAB_FAILED = 'The M-Lab speed test could not finish.';
/** ndt7 runs each direction for about ten seconds. */
const DIRECTION_SECONDS = 10;

/** What ndt7 reports in its measurement callbacks. Fields can be missing. */
export interface Ndt7Measurement {
  readonly Source?: string;
  readonly Data?: {
    /** Server measurements only, and not from every server. */
    readonly ConnectionInfo?: { readonly Client?: string };
    readonly MeanClientMbps?: number;
    readonly ElapsedTime?: number;
    readonly TCPInfo?: {
      /** Microseconds. */
      readonly MinRTT?: number;
      readonly SmoothedRTT?: number;
      readonly RTTVar?: number;
      readonly BytesReceived?: number;
      /** Microseconds. */
      readonly ElapsedTime?: number;
    };
  };
}

export interface Ndt7Complete {
  readonly LastClientMeasurement?: { readonly MeanClientMbps?: number };
  readonly LastServerMeasurement?: Ndt7Measurement['Data'];
}

export interface Ndt7Server {
  readonly machine?: string;
  readonly location?: { readonly city?: string; readonly country?: string };
}

export interface Ndt7Config {
  userAcceptedDataPolicy: boolean;
  downloadworkerfile: string;
  uploadworkerfile: string;
  metadata: Record<string, string>;
}

export interface Ndt7Callbacks {
  error?: (message: unknown) => void;
  serverChosen?: (server: Ndt7Server) => void;
  downloadMeasurement?: (measurement: Ndt7Measurement) => void;
  downloadComplete?: (complete: Ndt7Complete) => void;
  uploadMeasurement?: (measurement: Ndt7Measurement) => void;
  uploadComplete?: (complete: Ndt7Complete) => void;
}

/** The parts of @m-lab/ndt7 this provider uses. */
export interface Ndt7Library {
  discoverServerURLs(config: Ndt7Config, callbacks: Ndt7Callbacks): Promise<Record<string, string>>;
  downloadTest(
    config: Ndt7Config,
    callbacks: Ndt7Callbacks,
    urls: Promise<Record<string, string>>,
  ): Promise<number | undefined>;
  uploadTest(
    config: Ndt7Config,
    callbacks: Ndt7Callbacks,
    urls: Promise<Record<string, string>>,
  ): Promise<number | undefined>;
}

export interface MlabOptions {
  readonly lib: Ndt7Library;
  /** URLs of the built download and upload worker scripts. */
  readonly downloadWorkerUrl: string;
  readonly uploadWorkerUrl: string;
  /** Keep the client address the server reports, as the public IP. */
  readonly recordPublicIp?: boolean;
}

/** "City, CC" from the locate service's answer, or the machine name. */
export function mlabServerLabel(server: Ndt7Server): string | null {
  const city = server.location?.city;
  const country = server.location?.country;
  const label = city && country ? `${city}, ${country}` : (city ?? server.machine ?? null);
  return label ? label.slice(0, 256) : null;
}

const mbpsToBps = (mbps: number | undefined): number | null =>
  typeof mbps === 'number' ? cleanRate(mbps * 1e6) : null;
const usToMs = (us: number | undefined): number | null =>
  typeof us === 'number' ? cleanNumber(us / 1000) : null;

/** Upload speed as the server saw it: what it received over the time it took. */
export function serverReceivedBps(data: Ndt7Measurement['Data']): number | null {
  const info = data?.TCPInfo;
  if (!info || typeof info.BytesReceived !== 'number' || typeof info.ElapsedTime !== 'number') {
    return null;
  }
  if (info.ElapsedTime <= 0) return null;
  return cleanRate((info.BytesReceived * 8) / (info.ElapsedTime / 1e6));
}

/**
 * M-Lab's NDT7 test. The library asks M-Lab's locate service for a nearby
 * server and runs download, then upload, each in a Web Worker. Main checks the
 * user accepted M-Lab's data policy before it starts a test.
 */
export function createMlabProvider(options: MlabOptions): SpeedProvider {
  return {
    async run(onProgress: (progress: ProviderProgress) => void, signal: AbortSignal) {
      if (signal.aborted) throw abortError();
      const config: Ndt7Config = {
        userAcceptedDataPolicy: true,
        downloadworkerfile: options.downloadWorkerUrl,
        uploadworkerfile: options.uploadWorkerUrl,
        metadata: { client_name: 'boafodesk' },
      };
      let failed = false;
      let server: string | null = null;
      let downloadBps: number | null = null;
      let uploadBps: number | null = null;
      let latencyMs: number | null = null;
      let jitterMs: number | null = null;
      let publicIp: string | null = null;
      const notePublicIp = (measurement: Ndt7Measurement): void => {
        if (options.recordPublicIp && publicIp === null) {
          publicIp = ipFromHostPort(measurement.Data?.ConnectionInfo?.Client);
        }
      };

      // ndt7 cannot be stopped. On abort the test is dropped, and main closes
      // the page, which ends the workers.
      let onAbort: () => void = () => {};
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const guard = <T>(work: Promise<T>): Promise<T> => Promise.race([work, aborted]);

      const callbacks: Ndt7Callbacks = {
        // The library's messages can carry server URLs with access tokens, so
        // they are never passed on.
        error: () => {
          failed = true;
        },
        serverChosen: (chosen) => {
          server = mlabServerLabel(chosen);
        },
        downloadMeasurement: (measurement) => {
          if (signal.aborted) return;
          const data = measurement.Data;
          if (measurement.Source === 'server') {
            notePublicIp(measurement);
            latencyMs =
              usToMs(data?.TCPInfo?.MinRTT) ?? usToMs(data?.TCPInfo?.SmoothedRTT) ?? latencyMs;
            jitterMs = usToMs(data?.TCPInfo?.RTTVar) ?? jitterMs;
            return;
          }
          downloadBps = mbpsToBps(data?.MeanClientMbps) ?? downloadBps;
          const elapsed = Math.min(1, (data?.ElapsedTime ?? 0) / DIRECTION_SECONDS);
          onProgress({
            phase: 'download',
            progress: elapsed / 2,
            downloadBps,
            uploadBps,
            latencyMs,
          });
        },
        downloadComplete: (complete) => {
          downloadBps = mbpsToBps(complete.LastClientMeasurement?.MeanClientMbps) ?? downloadBps;
        },
        uploadMeasurement: (measurement) => {
          if (signal.aborted) return;
          const data = measurement.Data;
          if (measurement.Source === 'server') {
            notePublicIp(measurement);
            uploadBps = serverReceivedBps(data) ?? uploadBps;
            return;
          }
          uploadBps ??= mbpsToBps(data?.MeanClientMbps);
          const elapsed = Math.min(1, (data?.ElapsedTime ?? 0) / DIRECTION_SECONDS);
          onProgress({
            phase: 'upload',
            progress: 0.5 + elapsed / 2,
            downloadBps,
            uploadBps,
            latencyMs,
          });
        },
        uploadComplete: (complete) => {
          uploadBps =
            serverReceivedBps(complete.LastServerMeasurement) ??
            mbpsToBps(complete.LastClientMeasurement?.MeanClientMbps) ??
            uploadBps;
        },
      };

      try {
        const urls = options.lib.discoverServerURLs(config, callbacks);
        // Settled here so a failed lookup does not surface as an unhandled
        // rejection; the tests below see the failure through their own await.
        urls.catch(() => undefined);
        const downloadCode = await guard(options.lib.downloadTest(config, callbacks, urls));
        if (downloadCode !== 0 || failed) throw new SafeError(MLAB_FAILED);
        onProgress({ phase: 'upload', progress: 0.5, downloadBps, uploadBps, latencyMs });
        const uploadCode = await guard(options.lib.uploadTest(config, callbacks, urls));
        if (uploadCode !== 0 || failed) throw new SafeError(MLAB_FAILED);
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
      if (downloadBps === null && uploadBps === null) throw new SafeError(MLAB_FAILED);
      const result: ProviderResult = {
        downloadBps,
        uploadBps,
        latencyMs,
        jitterMs,
        server,
        publicIp,
      };
      return result;
    },
  };
}
