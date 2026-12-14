import { describe, expect, it } from 'vitest';
import type { SpeedNetwork, SpeedResult } from '@boafodesk/contracts';
import { defaultCsvName, resultsToCsv, textCell } from './csv';

const network = (change: Partial<SpeedNetwork> = {}): SpeedNetwork => ({
  id: 'a'.repeat(64),
  kind: 'wifi',
  name: null,
  detectedLabel: '',
  metered: 'auto',
  detectedMetered: null,
  lastSeenAt: 0,
  ...change,
});

const result = (change: Partial<SpeedResult> = {}): SpeedResult => ({
  id: 1,
  startedAt: Date.UTC(2026, 11, 7, 9, 30, 0),
  provider: 'cloudflare',
  networkId: 'a'.repeat(64),
  trigger: 'manual',
  downloadBps: 251_234_567,
  uploadBps: 40_000_000,
  latencyMs: 12.25,
  jitterMs: null,
  server: 'Accra',
  publicIp: null,
  ...change,
});

describe('textCell', () => {
  it('quotes separators, quotes and line breaks', () => {
    expect(textCell('plain')).toBe('plain');
    expect(textCell('a,b')).toBe('"a,b"');
    expect(textCell('say "hi"')).toBe('"say ""hi"""');
    expect(textCell('two\nlines')).toBe('"two\nlines"');
    expect(textCell(null)).toBe('');
  });

  it('defuses cells a spreadsheet would run as a formula', () => {
    expect(textCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(textCell('+1')).toBe("'+1");
    expect(textCell('-cmd')).toBe("'-cmd");
    expect(textCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });
});

describe('resultsToCsv', () => {
  it('writes the header and one row per result in UTC', () => {
    const csv = resultsToCsv([result()], [network({ detectedLabel: 'Home' })]);
    expect(csv).toBe(
      'started_at,provider,network,network_id,trigger,download_mbps,upload_mbps,latency_ms,jitter_ms,server,public_ip\r\n' +
        `2026-12-07T09:30:00.000Z,cloudflare,Home,${'a'.repeat(64)},manual,251.235,40,12.25,,Accra,\r\n`,
    );
  });

  it('prefers the user name, then the SSID, then the kind id', () => {
    const label = (change: Partial<SpeedNetwork>): string =>
      resultsToCsv([result()], [network(change)])
        .split('\r\n')[1]!
        .split(',')[2]!;
    expect(label({ name: 'Office', detectedLabel: 'Home' })).toBe('Office');
    expect(label({ detectedLabel: 'Home' })).toBe('Home');
    expect(label({})).toBe('wifi');
  });

  it('guards the user-controlled network name and server label', () => {
    const csv = resultsToCsv([result({ server: '=1+1' })], [network({ name: '@evil, "named"' })]);
    expect(csv).toContain(`"'@evil, ""named"""`);
    expect(csv).toContain(",'=1+1,\r\n");
  });

  it('writes the public IP only when the result has one', () => {
    const rows = resultsToCsv(
      [result({ publicIp: '203.0.113.7' }), result({ id: 2, publicIp: '2001:db8::1' })],
      [network()],
    ).split('\r\n');
    expect(rows[1]!.endsWith(',Accra,203.0.113.7')).toBe(true);
    expect(rows[2]!.endsWith(',Accra,2001:db8::1')).toBe(true);
  });

  it('never carries a MAC or gateway address', () => {
    const csv = resultsToCsv([result()], [network()]);
    expect(csv).not.toMatch(/([0-9a-f]{2}:){5}[0-9a-f]{2}/i);
    expect(csv).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
  });
});

it('names the file after the local date', () => {
  expect(defaultCsvName(new Date(2026, 0, 5, 23, 0))).toBe('boafodesk-speed-2026-01-05.csv');
});
