import type { ConfigOptions, Results } from '@cloudflare/speedtest';
import { describe, expect, it, vi } from 'vitest';
import {
  CLOUDFLARE_FAILED,
  CLOUDFLARE_MAX_ERRORS,
  CLOUDFLARE_MEASUREMENTS,
  createCloudflareProvider,
  type CloudflareEngine,
} from './cloudflare';
import type { ProviderProgress } from './types';

function fakeResults(values: {
  download?: number;
  upload?: number;
  latency?: number;
  jitter?: number | null;
}): Results {
  return {
    getDownloadBandwidth: () => values.download,
    getUploadBandwidth: () => values.upload,
    getUnloadedLatency: () => values.latency,
    getUnloadedJitter: () => values.jitter,
  } as unknown as Results;
}

class FakeEngine implements CloudflareEngine {
  results = fakeResults({});
  onResultsChange: CloudflareEngine['onResultsChange'] = () => {};
  onPhaseChange: CloudflareEngine['onPhaseChange'] = () => {};
  onFinish: CloudflareEngine['onFinish'] = () => {};
  onError: CloudflareEngine['onError'] = () => {};
  play = vi.fn();
  pause = vi.fn();
}

function setup() {
  const engine = new FakeEngine();
  let config: ConfigOptions | null = null;
  const provider = createCloudflareProvider((options) => {
    config = options;
    return engine;
  });
  return { engine, provider, config: () => config };
}

describe('createCloudflareProvider', () => {
  it('turns logging and TURN off and starts the engine', async () => {
    const { engine, provider, config } = setup();
    const running = provider.run(() => {}, new AbortController().signal);
    expect(config()).toMatchObject({
      autoStart: false,
      logMeasurementApiUrl: null,
      logAimApiUrl: null,
      turnServerUri: null,
      turnServerCredsApiUrl: null,
      turnServerUser: null,
      turnServerPass: null,
      includeCredentials: false,
    });
    expect(config()?.measurements?.some((m) => m.type === 'packetLoss')).toBe(false);
    expect(engine.play).toHaveBeenCalledTimes(1);
    engine.onFinish(fakeResults({ download: 1e8, upload: 2e7, latency: 11, jitter: 1.2 }));
    await expect(running).resolves.toEqual({
      downloadBps: 1e8,
      uploadBps: 2e7,
      latencyMs: 11,
      jitterMs: 1.2,
      server: 'speed.cloudflare.com',
    });
  });

  it('maps phases and results to progress', async () => {
    const { engine, provider } = setup();
    const seen: ProviderProgress[] = [];
    const running = provider.run((p) => seen.push(p), new AbortController().signal);
    engine.onPhaseChange({ measurementId: 0, measurement: { type: 'latency', numPackets: 20 } });
    engine.results = fakeResults({ download: 5e6, latency: 9 });
    engine.onPhaseChange({
      measurementId: 3,
      measurement: { type: 'download', bytes: 1e6, count: 6 },
    });
    engine.onResultsChange({ type: 'download' });
    expect(seen[0]).toEqual({
      phase: 'latency',
      progress: 0,
      downloadBps: null,
      uploadBps: null,
      latencyMs: null,
    });
    expect(seen.at(-1)).toEqual({
      phase: 'download',
      progress: 3 / CLOUDFLARE_MEASUREMENTS.length,
      downloadBps: 5e6,
      uploadBps: null,
      latencyMs: 9,
    });
    engine.onFinish(fakeResults({ download: 1e6 }));
    await expect(running).resolves.toMatchObject({ uploadBps: null, jitterMs: null });
  });

  it('gives up after repeated errors with a safe message', async () => {
    const { engine, provider } = setup();
    const running = provider.run(() => {}, new AbortController().signal);
    for (let i = 0; i < CLOUDFLARE_MAX_ERRORS - 1; i += 1) engine.onError('ERR https://x?token=1');
    engine.onError('ERR', 500);
    await expect(running).rejects.toThrow(CLOUDFLARE_FAILED);
    expect(engine.pause).toHaveBeenCalled();
  });

  it('fails when nothing was measured', async () => {
    const { engine, provider } = setup();
    const running = provider.run(() => {}, new AbortController().signal);
    engine.onFinish(fakeResults({ latency: 10 }));
    await expect(running).rejects.toThrow(CLOUDFLARE_FAILED);
  });

  it('pauses the engine and rejects with AbortError on abort', async () => {
    const { engine, provider } = setup();
    const controller = new AbortController();
    const running = provider.run(() => {}, controller.signal);
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.pause).toHaveBeenCalled();
  });
});
