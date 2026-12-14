import { describe, expect, it } from 'vitest';
import {
  createLibreSpeedProvider,
  jitter,
  LIBRESPEED_MESSAGES,
  libreSpeedBase,
  libreSpeedEndpoint,
  median,
  parseGetIp,
  ThroughputMeter,
  type LibreSpeedDeps,
} from './librespeed';
import type { ProviderProgress } from './types';

describe('libreSpeedBase', () => {
  it('adds a trailing slash and drops query, hash and spaces', () => {
    expect(libreSpeedBase(' https://speed.example/test?x=1#y ')?.href).toBe(
      'https://speed.example/test/',
    );
    expect(libreSpeedBase('http://10.0.0.5:8080/')?.href).toBe('http://10.0.0.5:8080/');
  });

  it('rejects other schemes, credentials and junk', () => {
    expect(libreSpeedBase('ftp://speed.example/')).toBeNull();
    expect(libreSpeedBase('https://user:pw@speed.example/')).toBeNull();
    expect(libreSpeedBase('not a url')).toBeNull();
  });
});

describe('libreSpeedEndpoint', () => {
  it('builds backend URLs under the base path', () => {
    const base = libreSpeedBase('https://speed.example/ls') as URL;
    expect(libreSpeedEndpoint(base, 'garbage.php', 'n1', { ckSize: '100' })).toBe(
      'https://speed.example/ls/backend/garbage.php?cors=true&ckSize=100&r=n1',
    );
    expect(libreSpeedEndpoint(base, 'empty.php', 'n2')).toBe(
      'https://speed.example/ls/backend/empty.php?cors=true&r=n2',
    );
  });
});

describe('statistics', () => {
  it('computes the median', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('computes jitter as the mean change between samples', () => {
    expect(jitter([10])).toBeNull();
    expect(jitter([10, 14, 12, 12])).toBe(2);
  });
});

describe('ThroughputMeter', () => {
  it('leaves out bytes moved during the warm-up', () => {
    const meter = new ThroughputMeter(0, 1000);
    meter.add(1_000_000, 500);
    meter.add(0, 1000);
    meter.add(250_000, 1500);
    expect(meter.bps(2000)).toBe(2_000_000);
  });

  it('falls back to the whole window when nothing came after the warm-up', () => {
    const meter = new ThroughputMeter(0, 1000);
    meter.add(125_000, 900);
    expect(meter.bps(2000)).toBe(500_000);
  });

  it('says nothing before any bytes', () => {
    expect(new ThroughputMeter(0, 0).bps(10)).toBeNull();
  });
});

function abortable(signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (): void => reject(new DOMException('aborted', 'AbortError'));
    if (signal?.aborted) {
      fail();
      return;
    }
    const timer = setTimeout(resolve, 1);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      fail();
    });
  });
}

function fakeServer(options: { fail?: boolean; ip?: string } = {}) {
  const urls: string[] = [];
  let uploaded = 0;
  const fakeFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    await abortable(init?.signal);
    if (options.fail) throw new TypeError('Failed to fetch');
    if (init?.method === 'POST') {
      uploaded += (init.body as Uint8Array).byteLength;
      return new Response('');
    }
    if (url.includes('garbage.php')) return new Response(new Uint8Array(64 * 1024));
    if (url.includes('getIP.php')) {
      return options.ip === undefined
        ? new Response('missing', { status: 404 })
        : new Response(options.ip);
    }
    return new Response('');
  };
  return { fetch: fakeFetch as typeof fetch, urls, uploaded: () => uploaded };
}

const tiny = {
  pings: 3,
  downloadMs: 40,
  uploadMs: 40,
  warmUpMs: 0,
  downloadStreams: 2,
  uploadStreams: 2,
  downloadChunkMiB: 1,
  uploadMinBytes: 1024,
  uploadMaxBytes: 4096,
  tickMs: 10,
};

function deps(server: ReturnType<typeof fakeServer>): LibreSpeedDeps {
  return {
    fetch: server.fetch,
    now: () => performance.now(),
    randomBytes: (target) => target.fill(7),
    timings: tiny,
  };
}

describe('createLibreSpeedProvider', () => {
  it('needs a valid server address', () => {
    const server = fakeServer();
    expect(() => createLibreSpeedProvider(undefined, deps(server))).toThrow(
      LIBRESPEED_MESSAGES.noUrl,
    );
    expect(() => createLibreSpeedProvider('file:///etc', deps(server))).toThrow(
      LIBRESPEED_MESSAGES.badUrl,
    );
  });

  it('measures latency, download and upload against the server', async () => {
    const server = fakeServer();
    const seen: ProviderProgress[] = [];
    const result = await createLibreSpeedProvider('http://ls.local:8080', deps(server)).run(
      (p) => seen.push(p),
      new AbortController().signal,
    );
    expect(result.server).toBe('ls.local:8080');
    expect(result.downloadBps).toBeGreaterThan(0);
    expect(result.uploadBps).toBeGreaterThan(0);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.jitterMs).not.toBeNull();
    expect(server.uploaded()).toBeGreaterThan(0);
    expect(server.urls.every((u) => u.startsWith('http://ls.local:8080/backend/'))).toBe(true);
    expect(server.urls.filter((u) => u.includes('empty.php')).length).toBeGreaterThanOrEqual(4);
    expect(new Set(seen.map((p) => p.phase))).toEqual(new Set(['latency', 'download', 'upload']));
    expect(seen.at(-1)?.progress).toBe(1);
    expect(result.publicIp).toBeNull();
    expect(server.urls.some((u) => u.includes('getIP.php'))).toBe(false);
  });

  it('reports an unreachable server with a safe message', async () => {
    const run = createLibreSpeedProvider('http://ls.local', deps(fakeServer({ fail: true }))).run(
      () => {},
      new AbortController().signal,
    );
    await expect(run).rejects.toThrow(LIBRESPEED_MESSAGES.unreachable);
  });

  it('rejects with AbortError when cancelled', async () => {
    const controller = new AbortController();
    const run = createLibreSpeedProvider('http://ls.local', deps(fakeServer())).run((p) => {
      if (p.phase === 'download') controller.abort();
    }, controller.signal);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('public IP', () => {
  it('reads getIP.php answers in JSON or plain text', () => {
    expect(parseGetIp('{"processedString":"203.0.113.7 - Example ISP","rawIspInfo":""}')).toBe(
      '203.0.113.7',
    );
    expect(parseGetIp('2001:DB8::1\n')).toBe('2001:db8::1');
    expect(parseGetIp('{"processedString":42}')).toBeNull();
    expect(parseGetIp('{broken')).toBeNull();
    expect(parseGetIp('<html>not found</html>')).toBeNull();
  });

  it('asks the server for the address only when asked to record it', async () => {
    const server = fakeServer({ ip: '198.51.100.4' });
    const result = await createLibreSpeedProvider('http://ls.local', {
      ...deps(server),
      recordPublicIp: true,
    }).run(() => {}, new AbortController().signal);
    expect(result.publicIp).toBe('198.51.100.4');
    expect(server.urls.filter((u) => u.includes('getIP.php'))).toHaveLength(1);
  });

  it('keeps the result when the server has no getIP.php', async () => {
    const server = fakeServer();
    const result = await createLibreSpeedProvider('http://ls.local', {
      ...deps(server),
      recordPublicIp: true,
    }).run(() => {}, new AbortController().signal);
    expect(result.downloadBps).toBeGreaterThan(0);
    expect(result.publicIp).toBeNull();
  });
});
