import {
  abortError,
  cleanIp,
  isAbortError,
  PUBLIC_IP_TIMEOUT_MS,
  SafeError,
  type ProviderProgress,
  type ProviderResult,
  type RunnerPhase,
  type SpeedProvider,
} from './types';

/**
 * A client for a LibreSpeed server, written from its HTTP endpoints:
 * backend/empty.php answers small GETs (latency) and swallows POST bodies
 * (upload), backend/garbage.php?ckSize=N streams N MiB of filler (download).
 * The "cors" parameter asks the server for CORS headers, which this page needs
 * because it is not served by the LibreSpeed server. backend/getIP.php
 * answers with the client's address, asked for only when the user records the
 * public IP.
 */

export const LIBRESPEED_MESSAGES = {
  noUrl: 'Set the address of your LibreSpeed server first.',
  badUrl: 'The LibreSpeed server address is not a valid http or https URL.',
  unreachable: 'Could not reach the LibreSpeed server. Check its address.',
} as const;

export interface LibreSpeedTimings {
  readonly pings: number;
  readonly downloadMs: number;
  readonly uploadMs: number;
  /** Bytes moved in the first part of each direction are not counted. */
  readonly warmUpMs: number;
  readonly downloadStreams: number;
  readonly uploadStreams: number;
  /** MiB each download request asks for. Requests repeat until time is up. */
  readonly downloadChunkMiB: number;
  readonly uploadMinBytes: number;
  readonly uploadMaxBytes: number;
  /** How often progress is reported during transfers. */
  readonly tickMs: number;
}

export const DEFAULT_LIBRESPEED_TIMINGS: LibreSpeedTimings = {
  pings: 10,
  downloadMs: 10_000,
  uploadMs: 10_000,
  warmUpMs: 2_000,
  downloadStreams: 4,
  uploadStreams: 3,
  downloadChunkMiB: 100,
  uploadMinBytes: 256 * 1024,
  uploadMaxBytes: 16 * 1024 * 1024,
  tickMs: 200,
};

export interface LibreSpeedDeps {
  readonly fetch: typeof fetch;
  readonly now: () => number;
  /** Fills a buffer with bytes that do not compress. */
  readonly randomBytes: (target: Uint8Array<ArrayBuffer>) => void;
  readonly timings?: Partial<LibreSpeedTimings>;
  /** Ask the server for the client's address after the test. */
  readonly recordPublicIp?: boolean;
}

/** The server's base URL with a trailing slash and no query or hash, or null. */
export function libreSpeedBase(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

/** An endpoint URL under the base, with a cache-busting value. */
export function libreSpeedEndpoint(
  base: URL,
  file: 'empty.php' | 'garbage.php' | 'getIP.php',
  nonce: string,
  params: Record<string, string> = {},
): string {
  const url = new URL(`backend/${file}`, base);
  url.searchParams.set('cors', 'true');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set('r', nonce);
  return url.href;
}

/**
 * The address in a getIP.php answer: JSON with processedString (the address,
 * then ISP details after " - " when the server adds them) or plain text.
 */
export function parseGetIp(body: string): string | null {
  let text = body.trim();
  if (text.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text);
      const value = (parsed as { processedString?: unknown }).processedString;
      if (typeof value !== 'string') return null;
      text = value;
    } catch {
      return null;
    }
  }
  return cleanIp(text.split(/\s/, 1)[0]);
}

/** Median of the samples, or null when there are none. */
export function median(samples: readonly number[]): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** Mean absolute difference between consecutive samples, or null with fewer than two. */
export function jitter(samples: readonly number[]): number | null {
  if (samples.length < 2) return null;
  let total = 0;
  for (let i = 1; i < samples.length; i += 1) {
    total += Math.abs((samples[i] as number) - (samples[i - 1] as number));
  }
  return total / (samples.length - 1);
}

/**
 * Counts bytes over time and reports bits per second, leaving out the bytes
 * moved during the warm-up, while connections ramp up.
 */
export class ThroughputMeter {
  private total = 0;
  private base: { bytes: number; at: number } | null = null;

  constructor(
    private readonly startedAt: number,
    private readonly warmUpMs: number,
  ) {}

  add(bytes: number, now: number): void {
    this.markWarmUp(now);
    this.total += bytes;
  }

  /** Bits per second so far, or null when nothing can be said yet. */
  bps(now: number): number | null {
    this.markWarmUp(now);
    const base = this.base;
    if (base !== null && now > base.at && this.total > base.bytes) {
      return ((this.total - base.bytes) * 8 * 1000) / (now - base.at);
    }
    // Slow links may finish the warm-up without a byte: use everything.
    if (now > this.startedAt && this.total > 0) {
      return (this.total * 8 * 1000) / (now - this.startedAt);
    }
    return null;
  }

  private markWarmUp(now: number): void {
    if (this.base === null && now - this.startedAt >= this.warmUpMs) {
      this.base = { bytes: this.total, at: now };
    }
  }
}

/** Progress range of each phase within the whole test. */
const PHASE_RANGE: Record<Exclude<RunnerPhase, 'starting'>, [number, number]> = {
  latency: [0, 0.1],
  download: [0.1, 0.55],
  upload: [0.55, 1],
};

function phaseProgress(phase: keyof typeof PHASE_RANGE, fraction: number): number {
  const [from, to] = PHASE_RANGE[phase];
  return from + (to - from) * Math.min(1, Math.max(0, fraction));
}

/** Runs `work` until `ms` pass, then aborts it. Rejects only for real failures. */
async function forDuration(
  ms: number,
  outer: AbortSignal,
  work: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  outer.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, ms);
  try {
    await work(controller.signal);
  } catch (error) {
    if (!(controller.signal.aborted && isAbortError(error))) throw error;
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', stop);
    // Stops the other streams when one of them failed.
    controller.abort();
  }
  if (outer.aborted) throw abortError();
}

/** The user's own LibreSpeed server. */
export function createLibreSpeedProvider(
  rawUrl: string | undefined,
  deps: LibreSpeedDeps,
): SpeedProvider {
  if (!rawUrl) throw new SafeError(LIBRESPEED_MESSAGES.noUrl);
  const base = libreSpeedBase(rawUrl);
  if (!base) throw new SafeError(LIBRESPEED_MESSAGES.badUrl);
  const timings: LibreSpeedTimings = { ...DEFAULT_LIBRESPEED_TIMINGS, ...deps.timings };
  let counter = 0;
  const nonce = (): string => `${Date.now().toString(36)}${(counter += 1).toString(36)}`;

  const request = async (url: string, init: RequestInit): Promise<Response> => {
    let response: Response;
    try {
      response = await deps.fetch(url, { cache: 'no-store', credentials: 'omit', ...init });
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new SafeError(LIBRESPEED_MESSAGES.unreachable);
    }
    if (!response.ok) throw new SafeError(LIBRESPEED_MESSAGES.unreachable);
    return response;
  };

  /** Best effort: older servers may lack getIP.php, and the result stands without it. */
  const lookupIp = async (signal: AbortSignal): Promise<string | null> => {
    try {
      const response = await deps.fetch(libreSpeedEndpoint(base, 'getIP.php', nonce()), {
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.any([signal, AbortSignal.timeout(PUBLIC_IP_TIMEOUT_MS)]),
      });
      if (!response.ok) return null;
      return parseGetIp((await response.text()).slice(0, 4096));
    } catch {
      return null;
    }
  };

  return {
    async run(onProgress: (progress: ProviderProgress) => void, signal: AbortSignal) {
      if (signal.aborted) throw abortError();
      let downloadBps: number | null = null;
      let uploadBps: number | null = null;
      let latencyMs: number | null = null;
      const report = (phase: keyof typeof PHASE_RANGE, fraction: number): void =>
        onProgress({
          phase,
          progress: phaseProgress(phase, fraction),
          downloadBps,
          uploadBps,
          latencyMs,
        });

      // Latency: the first request also opens the connection, so it is dropped.
      const pings: number[] = [];
      for (let i = 0; i <= timings.pings; i += 1) {
        const started = deps.now();
        const response = await request(libreSpeedEndpoint(base, 'empty.php', nonce()), { signal });
        await response.arrayBuffer();
        if (i > 0) pings.push(deps.now() - started);
        latencyMs = median(pings);
        report('latency', i / timings.pings);
      }
      const jitterMs = jitter(pings);

      // Download: parallel streams of filler until time is up.
      const download = new ThroughputMeter(deps.now(), timings.warmUpMs);
      const downloadStart = deps.now();
      const downloadTick = setInterval(() => {
        downloadBps = download.bps(deps.now()) ?? downloadBps;
        report('download', (deps.now() - downloadStart) / timings.downloadMs);
      }, timings.tickMs);
      try {
        await forDuration(timings.downloadMs, signal, async (stop) => {
          const stream = async (): Promise<void> => {
            while (!stop.aborted) {
              const url = libreSpeedEndpoint(base, 'garbage.php', nonce(), {
                ckSize: String(timings.downloadChunkMiB),
              });
              const response = await request(url, { signal: stop });
              if (!response.body) throw new SafeError(LIBRESPEED_MESSAGES.unreachable);
              const reader = response.body.getReader();
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                download.add(value.byteLength, deps.now());
              }
            }
          };
          await Promise.all(Array.from({ length: timings.downloadStreams }, stream));
        });
      } finally {
        clearInterval(downloadTick);
      }
      downloadBps = download.bps(deps.now());
      report('download', 1);

      // Upload: parallel POSTs of random bytes. Each is counted when it is
      // done, and sizes grow while requests finish quickly, so the time spent
      // between requests stays small on fast links.
      const payload = new Uint8Array(timings.uploadMaxBytes);
      for (let offset = 0; offset < payload.length; offset += 65_536) {
        deps.randomBytes(payload.subarray(offset, Math.min(payload.length, offset + 65_536)));
      }
      const upload = new ThroughputMeter(deps.now(), timings.warmUpMs);
      const uploadStart = deps.now();
      const uploadTick = setInterval(() => {
        uploadBps = upload.bps(deps.now()) ?? uploadBps;
        report('upload', (deps.now() - uploadStart) / timings.uploadMs);
      }, timings.tickMs);
      try {
        await forDuration(timings.uploadMs, signal, async (stop) => {
          const stream = async (): Promise<void> => {
            let size = timings.uploadMinBytes;
            while (!stop.aborted) {
              const started = deps.now();
              const url = libreSpeedEndpoint(base, 'empty.php', nonce());
              const response = await request(url, {
                method: 'POST',
                body: payload.subarray(0, size),
                signal: stop,
              });
              await response.arrayBuffer();
              upload.add(size, deps.now());
              if (deps.now() - started < 500) size = Math.min(size * 2, timings.uploadMaxBytes);
            }
          };
          await Promise.all(Array.from({ length: timings.uploadStreams }, stream));
        });
      } finally {
        clearInterval(uploadTick);
      }
      uploadBps = upload.bps(deps.now());
      report('upload', 1);

      if (downloadBps === null && uploadBps === null) {
        throw new SafeError(LIBRESPEED_MESSAGES.unreachable);
      }
      const publicIp = deps.recordPublicIp ? await lookupIp(signal) : null;
      if (signal.aborted) throw abortError();
      const result: ProviderResult = {
        downloadBps,
        uploadBps,
        latencyMs,
        jitterMs,
        server: base.host,
        publicIp,
      };
      return result;
    },
  };
}
