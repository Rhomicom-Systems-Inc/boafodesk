import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OuiStatus } from '@boafodesk/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  downloadOuiCsv,
  OUI_MAX_BYTES,
  OUI_URL,
  OuiService,
  parseCsvRows,
  parseOuiCsv,
  vendorOf,
  type Fetch,
} from './oui';

const SAMPLE = [
  'Registry,Assignment,Organization Name,Organization Address',
  'MA-L,A0046B,"Example Devices, Inc.","1 Main St\nSpringfield"',
  'MA-L,3C22FB,Sample Networks,Somewhere',
  'MA-M,3C22FB1,Medium Block,Elsewhere',
  'MA-L,ZZZZZZ,Broken,Nowhere',
  'MA-L,001132,"Quote ""Co""\u0007",Here',
].join('\r\n');

const signal = new AbortController().signal;

const respond = (
  body: string | null,
  status = 200,
  headers: Record<string, string> = {},
): Response => new Response(body, { status, headers });

describe('OUI parsing', () => {
  it('splits RFC 4180 rows', () => {
    const rows: string[][] = [];
    parseCsvRows('a,"b,c",d\r\n"x ""y""",\n', (fields) => rows.push(fields) > 0);
    expect(rows).toEqual([
      ['a', 'b,c', 'd'],
      ['x "y"', ''],
    ]);
  });

  it('reads MA-L rows into lowercase prefixes and cleans names', () => {
    const vendors = parseOuiCsv(SAMPLE);
    expect([...vendors.entries()]).toEqual([
      ['a0046b', 'Example Devices, Inc.'],
      ['3c22fb', 'Sample Networks'],
      ['001132', 'Quote "Co"'],
    ]);
    expect(vendorOf(vendors, '3c:22:fb:9a:10:07')).toBe('Sample Networks');
    expect(vendorOf(vendors, '00:00:01:00:00:00')).toBeNull();
  });
});

describe('downloadOuiCsv', () => {
  it('follows same-host HTTPS redirects only', async () => {
    const fetch = vi.fn<Fetch>(async (url) =>
      url === OUI_URL ? respond(null, 302, { location: '/oui/v2/oui.csv' }) : respond(SAMPLE),
    );
    expect(await downloadOuiCsv(fetch, signal)).toBe(SAMPLE);
    expect(fetch.mock.calls.map(([url, init]) => [url, init.redirect])).toEqual([
      [OUI_URL, 'manual'],
      ['https://standards-oui.ieee.org/oui/v2/oui.csv', 'manual'],
    ]);
    for (const location of [
      'https://example.com/oui.csv',
      'http://standards-oui.ieee.org/oui.csv',
    ]) {
      await expect(
        downloadOuiCsv(async () => respond(null, 301, { location }), signal),
      ).rejects.toThrow('another site');
    }
    await expect(
      downloadOuiCsv(async () => respond(null, 302, { location: '/again' }), signal),
    ).rejects.toThrow('too often');
  });

  it('refuses errors and bodies over the cap', async () => {
    await expect(downloadOuiCsv(async () => respond('no', 503), signal)).rejects.toThrow('503');
    await expect(
      downloadOuiCsv(
        async () => respond('x', 200, { 'content-length': String(OUI_MAX_BYTES + 1) }),
        signal,
      ),
    ).rejects.toThrow('larger');
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk);
        if (sent > 20) controller.close();
      },
    });
    await expect(downloadOuiCsv(async () => new Response(stream), signal)).rejects.toThrow(
      'larger',
    );
    expect(sent).toBeLessThan(15);
  });
});

describe('OuiService', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  async function service(fetch: Fetch) {
    dir = await mkdtemp(join(tmpdir(), 'netscan-oui-'));
    const folder = join(dir, 'netscan');
    const statuses: OuiStatus[] = [];
    const oui = new OuiService({
      dir: () => folder,
      fetch,
      now: () => 5000,
      onStatus: (status) => statuses.push(status),
    });
    return { oui, statuses, folder };
  }

  it('starts with no consent and no list, and touches nothing', async () => {
    const fetch = vi.fn<Fetch>();
    const { oui } = await service(fetch);
    expect(await oui.status()).toEqual({
      consented: false,
      downloadedAt: null,
      entries: 0,
      downloading: false,
      lastError: null,
    });
    expect(oui.vendor('a0:04:6b:00:00:01')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('records consent, downloads once for concurrent calls and caches the list', async () => {
    const fetch = vi.fn<Fetch>(async () => respond(SAMPLE));
    const { oui, statuses, folder } = await service(fetch);
    const [first, second] = await Promise.all([oui.download(), oui.download()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      consented: true,
      downloadedAt: 5000,
      entries: 3,
      downloading: false,
      lastError: null,
    });
    expect(second).toEqual(first);
    expect(statuses[0]?.downloading).toBe(true);
    expect(statuses.at(-1)).toEqual(first);
    expect(oui.vendor('a0:04:6b:00:00:01')).toBe('Example Devices, Inc.');
    expect((await readdir(folder)).sort()).toEqual(['oui.csv', 'oui.json']);

    const reloaded = new OuiService({
      dir: () => folder,
      fetch,
      now: () => 0,
      onStatus: () => undefined,
    });
    expect(await reloaded.status()).toMatchObject({
      consented: true,
      downloadedAt: 5000,
      entries: 3,
    });
  });

  it('keeps consent and reports a failed download', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { oui, folder } = await service(async () => respond('<html>', 200));
    const status = await oui.download();
    spy.mockRestore();
    expect(status).toMatchObject({
      consented: true,
      downloadedAt: null,
      entries: 0,
      lastError: 'The vendor list was not in the expected format',
    });
    expect(JSON.parse(await readFile(join(folder, 'oui.json'), 'utf8'))).toEqual({
      consentedAt: 5000,
      downloadedAt: null,
    });
  });

  it('treats a broken cache as no list', async () => {
    const { folder } = await service(async () => respond(SAMPLE));
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'oui.json'), '{not json');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const oui = new OuiService({
      dir: () => folder,
      fetch: async () => respond(SAMPLE),
      now: () => 0,
      onStatus: () => undefined,
    });
    expect(await oui.status()).toMatchObject({ consented: false, downloadedAt: null, entries: 0 });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
