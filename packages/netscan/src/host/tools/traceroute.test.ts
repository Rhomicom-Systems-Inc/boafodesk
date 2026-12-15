import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TracerouteHop } from '@boafodesk/contracts';
import type { StreamRunner } from '../../shared/stream-command';
import {
  runTraceroute,
  tracerouteArgs,
  tracerouteCandidates,
  TracerouteParser,
} from './traceroute';

const fixture = (name: string): string[] =>
  readFileSync(join(__dirname, 'fixtures', name), 'utf8')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''));

/** The last state of each hop after reading a whole output. */
function parse(name: string): TracerouteHop[] {
  const parser = new TracerouteParser();
  const hops = new Map<number, TracerouteHop>();
  for (const line of fixture(name)) {
    const hop = parser.line(line);
    if (hop) hops.set(hop.hop, hop);
  }
  return [...hops.values()];
}

describe('traceroute arguments', () => {
  it('uses absolute paths and a numeric trace of at most 30 hops', () => {
    expect(tracerouteCandidates('darwin', 6, {})).toEqual(['/usr/sbin/traceroute6']);
    expect(tracerouteCandidates('win32', 4, { SystemRoot: 'C:\\Windows' })).toEqual([
      'C:\\Windows\\System32\\TRACERT.EXE',
    ]);
    const target = { address: '198.51.100.7', family: 4 as const };
    expect(tracerouteArgs('win32', target)).toEqual([
      '-d',
      '-h',
      '30',
      '-w',
      '2000',
      '-4',
      '198.51.100.7',
    ]);
    expect(tracerouteArgs('darwin', target)).toEqual([
      '-n',
      '-q',
      '3',
      '-w',
      '2',
      '-m',
      '30',
      '198.51.100.7',
    ]);
    expect(tracerouteArgs('linux', target)).toEqual([
      '-n',
      '-q',
      '3',
      '-w',
      '2',
      '-m',
      '30',
      '-4',
      '198.51.100.7',
    ]);
  });
});

describe('traceroute output', () => {
  it('reads Windows output in English, including a silent hop', () => {
    expect(parse('trace-win-en.txt')).toEqual([
      { hop: 1, addresses: ['192.168.1.1'], rttMs: [1, 1, 1] },
      { hop: 2, addresses: ['10.20.0.1'], rttMs: [8, 7, 9] },
      { hop: 3, addresses: [], rttMs: [null, null, null] },
      { hop: 4, addresses: ['198.51.100.7'], rttMs: [15, 14, 16] },
    ]);
  });

  it('reads localized Windows output from numbers and addresses only', () => {
    expect(parse('trace-win-de.txt')).toEqual([
      { hop: 1, addresses: ['192.168.1.1'], rttMs: [1, 1, 1] },
      { hop: 2, addresses: [], rttMs: [null, null, null] },
      { hop: 3, addresses: ['198.51.100.7'], rttMs: [15, 14, 16] },
    ]);
  });

  it('reads Windows IPv6 output', () => {
    expect(parse('trace-win-en-v6.txt')).toEqual([
      { hop: 1, addresses: ['2001:db8::1'], rttMs: [1, 1, 1] },
      { hop: 2, addresses: ['2001:db8::7'], rttMs: [9, 8, 8] },
    ]);
  });

  it('reads macOS output with a second router on a continuation line and ignores marks', () => {
    expect(parse('trace-darwin.txt')).toEqual([
      { hop: 1, addresses: ['192.168.1.1'], rttMs: [2.512, 1.904, 1.877] },
      { hop: 2, addresses: [], rttMs: [null, null, null] },
      { hop: 3, addresses: ['10.20.0.1', '10.20.0.2'], rttMs: [8.112, 9.02, 8.771] },
      { hop: 4, addresses: ['198.51.100.7'], rttMs: [15.3, 14.902, 15.011] },
    ]);
  });

  it('reads Linux output, IPv4 and IPv6', () => {
    expect(parse('trace-linux.txt')).toEqual([
      { hop: 1, addresses: ['172.30.0.1'], rttMs: [0.071, 0.02, 0.018] },
      { hop: 2, addresses: ['172.30.0.9'], rttMs: [null, 0.11, null] },
    ]);
    expect(parse('trace-linux-v6.txt').map((hop) => hop.addresses)).toEqual([
      ['2001:db8::1'],
      ['2001:db8::9'],
    ]);
  });

  it('ignores hop numbers out of range and stray indented text', () => {
    const parser = new TracerouteParser();
    expect(parser.line(' 31  192.0.2.1  1 ms')).toBeNull();
    expect(parser.line(' 0  192.0.2.1  1 ms')).toBeNull();
    expect(parser.line('    some text 12 ms')).toBeNull();
  });

  it('keeps at most nine addresses and times for one hop', () => {
    const parser = new TracerouteParser();
    const many = Array.from({ length: 12 }, (_, index) => `192.0.2.${index + 1} 1 ms`).join(' ');
    const hop = parser.line(` 1  ${many}`);
    expect(hop?.addresses).toHaveLength(9);
    expect(hop?.rttMs).toHaveLength(9);
  });
});

describe('runTraceroute', () => {
  const target = { address: '198.51.100.7', family: 4 as const };

  it('reports each hop as its lines arrive', async () => {
    const stream: StreamRunner = async (_file, _args, options) => {
      for (const line of fixture('trace-linux.txt')) options.onLine(line);
      return { code: 0 };
    };
    const hops: TracerouteHop[] = [];
    const finished = await runTraceroute(
      target,
      new AbortController().signal,
      { stream, platform: 'linux', traceroute: '/usr/bin/traceroute' },
      (hop) => hops.push(hop),
    );
    expect(finished).toBe(true);
    expect(hops.map((hop) => hop.hop)).toEqual([1, 2]);
  });

  it('says when the time limit ended the trace', async () => {
    const stream: StreamRunner = async () => ({ code: null });
    await expect(
      runTraceroute(
        target,
        new AbortController().signal,
        { stream, platform: 'linux', traceroute: '/t' },
        () => undefined,
      ),
    ).resolves.toBe(false);
  });
});
