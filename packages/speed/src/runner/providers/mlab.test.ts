import { describe, expect, it, vi } from 'vitest';
import {
  createMlabProvider,
  MLAB_FAILED,
  mlabServerLabel,
  serverReceivedBps,
  type Ndt7Callbacks,
  type Ndt7Config,
  type Ndt7Library,
} from './mlab';
import type { ProviderProgress } from './types';

interface Script {
  download?: (callbacks: Ndt7Callbacks) => number;
  upload?: (callbacks: Ndt7Callbacks) => number;
  discover?: (callbacks: Ndt7Callbacks) => Promise<Record<string, string>>;
}

function fakeLib(script: Script) {
  const configs: Ndt7Config[] = [];
  const lib: Ndt7Library = {
    discoverServerURLs: vi.fn((config, callbacks) => {
      configs.push(config);
      if (script.discover) return script.discover(callbacks);
      callbacks.serverChosen?.({
        machine: 'mlab1-los01',
        location: { city: 'Lagos', country: 'NG' },
      });
      return Promise.resolve({ '///ndt/v7/download': 'wss://x/download?access_token=secret' });
    }),
    downloadTest: vi.fn(async (_config, callbacks, urls) => {
      await urls;
      return script.download ? script.download(callbacks) : 0;
    }),
    uploadTest: vi.fn(async (_config, callbacks, urls) => {
      await urls;
      return script.upload ? script.upload(callbacks) : 0;
    }),
  };
  return { lib, configs };
}

const options = {
  downloadWorkerUrl: 'kd-speed://runner/d.js',
  uploadWorkerUrl: 'kd-speed://runner/u.js',
};

describe('mlab helpers', () => {
  it('labels the server by city and country, or machine', () => {
    expect(mlabServerLabel({ location: { city: 'Lagos', country: 'NG' } })).toBe('Lagos, NG');
    expect(mlabServerLabel({ machine: 'mlab1-los01' })).toBe('mlab1-los01');
    expect(mlabServerLabel({})).toBeNull();
  });

  it('computes upload speed from what the server received', () => {
    expect(
      serverReceivedBps({ TCPInfo: { BytesReceived: 12_500_000, ElapsedTime: 10_000_000 } }),
    ).toBe(10_000_000);
    expect(serverReceivedBps({ TCPInfo: { BytesReceived: 5, ElapsedTime: 0 } })).toBeNull();
    expect(serverReceivedBps(undefined)).toBeNull();
  });
});

describe('createMlabProvider', () => {
  it('runs download then upload and maps the measurements', async () => {
    const { lib, configs } = fakeLib({
      download: (cb) => {
        cb.downloadMeasurement?.({
          Source: 'server',
          Data: { TCPInfo: { MinRTT: 21_500, RTTVar: 3_000 } },
        });
        cb.downloadMeasurement?.({
          Source: 'client',
          Data: { MeanClientMbps: 80, ElapsedTime: 5 },
        });
        cb.downloadComplete?.({ LastClientMeasurement: { MeanClientMbps: 95 } });
        return 0;
      },
      upload: (cb) => {
        cb.uploadMeasurement?.({ Source: 'client', Data: { MeanClientMbps: 18, ElapsedTime: 10 } });
        cb.uploadComplete?.({
          LastServerMeasurement: {
            TCPInfo: { BytesReceived: 25_000_000, ElapsedTime: 10_000_000 },
          },
        });
        return 0;
      },
    });
    const seen: ProviderProgress[] = [];
    const result = await createMlabProvider({ lib, ...options }).run(
      (p) => seen.push(p),
      new AbortController().signal,
    );
    expect(configs[0]).toMatchObject({
      userAcceptedDataPolicy: true,
      downloadworkerfile: options.downloadWorkerUrl,
      uploadworkerfile: options.uploadWorkerUrl,
    });
    expect(result).toEqual({
      downloadBps: 95e6,
      uploadBps: 20e6,
      latencyMs: 21.5,
      jitterMs: 3,
      server: 'Lagos, NG',
      publicIp: null,
    });
    expect(seen[0]).toEqual({
      phase: 'download',
      progress: 0.25,
      downloadBps: 80e6,
      uploadBps: null,
      latencyMs: 21.5,
    });
    expect(seen.at(-1)).toMatchObject({ phase: 'upload', progress: 1, uploadBps: 18e6 });
  });

  it('fails with a safe message, never the library message', async () => {
    const { lib } = fakeLib({
      download: (cb) => {
        cb.error?.('Could not understand response from https://locate?token=secret');
        return 1;
      },
    });
    const running = createMlabProvider({ lib, ...options }).run(
      () => {},
      new AbortController().signal,
    );
    await expect(running).rejects.toThrow(MLAB_FAILED);
    expect(lib.uploadTest).not.toHaveBeenCalled();
  });

  it('fails when the locate service cannot be reached', async () => {
    const { lib } = fakeLib({
      discover: () => Promise.reject(new Error('TypeError: Failed to fetch')),
    });
    lib.downloadTest = vi.fn(async (_config, callbacks, urls) => {
      try {
        await urls;
        return 0;
      } catch (error) {
        callbacks.error?.(error);
        return undefined;
      }
    });
    const running = createMlabProvider({ lib, ...options }).run(
      () => {},
      new AbortController().signal,
    );
    await expect(running).rejects.toThrow(MLAB_FAILED);
  });

  it('rejects with AbortError when cancelled and skips the upload', async () => {
    const controller = new AbortController();
    const { lib } = fakeLib({});
    lib.downloadTest = vi.fn(() => {
      controller.abort();
      return new Promise<number>(() => {});
    });
    const running = createMlabProvider({ lib, ...options }).run(() => {}, controller.signal);
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(lib.uploadTest).not.toHaveBeenCalled();
  });
});

describe('public IP', () => {
  const script = (client: string | undefined): Script => ({
    download: (cb) => {
      cb.downloadMeasurement?.({
        Source: 'server',
        Data: { ConnectionInfo: { Client: client }, TCPInfo: { MinRTT: 20_000 } },
      });
      cb.downloadComplete?.({ LastClientMeasurement: { MeanClientMbps: 50 } });
      return 0;
    },
    upload: (cb) => {
      cb.uploadMeasurement?.({
        Source: 'server',
        Data: { ConnectionInfo: { Client: '[2001:db8::9]:40000' } },
      });
      return 0;
    },
  });

  it('takes the address from the first server measurement when asked', async () => {
    const { lib } = fakeLib(script('[2001:DB8::1]:51234'));
    const result = await createMlabProvider({ lib, ...options, recordPublicIp: true }).run(
      () => {},
      new AbortController().signal,
    );
    expect(result.publicIp).toBe('2001:db8::1');
  });

  it('falls back to a later measurement when the first has no usable address', async () => {
    const { lib } = fakeLib(script(undefined));
    const result = await createMlabProvider({ lib, ...options, recordPublicIp: true }).run(
      () => {},
      new AbortController().signal,
    );
    expect(result.publicIp).toBe('2001:db8::9');
  });

  it('keeps no address when not asked', async () => {
    const { lib } = fakeLib(script('203.0.113.7:51234'));
    const result = await createMlabProvider({ lib, ...options }).run(
      () => {},
      new AbortController().signal,
    );
    expect(result.publicIp).toBeNull();
  });
});
