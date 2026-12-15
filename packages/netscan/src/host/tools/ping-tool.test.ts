import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandRunner } from '../../shared/command';
import {
  parseReply,
  PING_INTERVAL_MS,
  runPing,
  toolPingArgs,
  toolPingCandidates,
} from './ping-tool';

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const v4 = { address: '192.0.2.10', family: 4 as const };
const v6 = { address: '2001:db8::10', family: 6 as const };

describe('ping tool arguments', () => {
  it('uses absolute paths and the separate macOS ping6', () => {
    expect(toolPingCandidates('darwin', 6, {})).toEqual(['/sbin/ping6']);
    expect(toolPingCandidates('darwin', 4, {})).toEqual(['/sbin/ping']);
    expect(toolPingCandidates('win32', 6, { SystemRoot: 'D:\\Win' })).toEqual([
      'D:\\Win\\System32\\PING.EXE',
    ]);
    expect(toolPingCandidates('linux', 4, {}).every((path) => path.startsWith('/'))).toBe(true);
  });

  it('sends one echo with the family flag each OS takes', () => {
    expect(toolPingArgs('win32', v6)).toEqual(['-n', '1', '-w', '1000', '-6', '2001:db8::10']);
    expect(toolPingArgs('darwin', v4)).toEqual(['-n', '-c', '1', '-W', '1000', '192.0.2.10']);
    expect(toolPingArgs('darwin', v6)).toEqual(['-n', '-c', '1', '2001:db8::10']);
    expect(toolPingArgs('linux', v4)).toEqual(['-n', '-c', '1', '-W', '1', '-4', '192.0.2.10']);
  });
});

describe('ping replies', () => {
  it('reads Windows IPv4 replies in English, German and French', () => {
    expect(parseReply('win32', v4, 0, fixture('ping-win-en-v4.txt'))).toBe(14);
    expect(parseReply('win32', v4, 0, fixture('ping-win-de-v4.txt'))).toBe(1);
    expect(parseReply('win32', v4, 0, fixture('ping-win-fr-v4.txt'))).toBe(23);
  });

  it('reads Windows IPv6 replies by the target address', () => {
    expect(parseReply('win32', v6, 0, fixture('ping-win-en-v6.txt'))).toBe(3);
    expect(parseReply('win32', v6, 0, fixture('ping-win-de-v6.txt'))).toBe(1);
    const other = { address: '2001:db8::11', family: 6 as const };
    expect(parseReply('win32', other, 0, fixture('ping-win-en-v6.txt'))).toBe('none');
  });

  it('counts a router saying unreachable as lost, even with exit code 0', () => {
    expect(parseReply('win32', v4, 0, fixture('ping-win-de-unreachable.txt'))).toBe('none');
  });

  it('reads macOS and Linux replies, ttl or hlim', () => {
    const local4 = { address: '127.0.0.1', family: 4 as const };
    expect(parseReply('darwin', local4, 0, fixture('ping-darwin-v4.txt'))).toBe(0.081);
    expect(
      parseReply('darwin', { address: '::1', family: 6 }, 0, fixture('ping-darwin-v6.txt')),
    ).toBe(0.054);
    expect(parseReply('linux', v4, 0, fixture('ping-linux-v4.txt'))).toBe(0.112);
    expect(parseReply('linux', v6, 0, fixture('ping-linux-v6.txt'))).toBe(0.204);
  });

  it('treats a non-zero exit as lost, and a reply with no time as measured by the caller', () => {
    expect(parseReply('linux', v4, 1, fixture('ping-linux-v4.txt'))).toBe('none');
    expect(parseReply('linux', v4, null, '')).toBe('none');
    expect(parseReply('linux', v4, 0, '')).toBeNull();
  });
});

describe('runPing', () => {
  const clock = (): { now: () => number; wait: (ms: number) => Promise<void>; waits: number[] } => {
    let time = 0;
    const waits: number[] = [];
    return {
      now: () => time,
      wait: async (ms) => {
        waits.push(ms);
        time += ms;
      },
      waits,
    };
  };

  it('starts echoes at least one second apart and stops at the count', async () => {
    const fake = clock();
    const starts: number[] = [];
    const run: CommandRunner = async () => {
      starts.push(fake.now());
      return { code: 0, stdout: fixture('ping-linux-v4.txt') };
    };
    const seen: [number, number | null][] = [];
    await runPing(
      v4,
      3,
      new AbortController().signal,
      { run, platform: 'linux', ping: '/bin/ping', now: fake.now, wait: fake.wait },
      (seq, rtt) => seen.push([seq, rtt]),
    );
    expect(seen).toEqual([
      [1, 0.112],
      [2, 0.112],
      [3, 0.112],
    ]);
    expect(starts).toEqual([0, PING_INTERVAL_MS, 2 * PING_INTERVAL_MS]);
  });

  it('does not wait after an echo that took the whole second', async () => {
    const fake = clock();
    const run: CommandRunner = async () => {
      const time = fake.now();
      await fake.wait(1500);
      expect(fake.now()).toBe(time + 1500);
      return { code: 1, stdout: '' };
    };
    const seen: (number | null)[] = [];
    await runPing(
      v4,
      2,
      new AbortController().signal,
      { run, platform: 'linux', ping: '/bin/ping', now: fake.now, wait: fake.wait },
      (_seq, rtt) => seen.push(rtt),
    );
    expect(seen).toEqual([null, null]);
    expect(fake.waits).toEqual([1500, 1500]);
  });

  it('runs until cancelled when there is no count', async () => {
    const fake = clock();
    const controller = new AbortController();
    const run: CommandRunner = async () => ({ code: 0, stdout: fixture('ping-linux-v4.txt') });
    let echoes = 0;
    await expect(
      runPing(
        v4,
        null,
        controller.signal,
        { run, platform: 'linux', ping: '/bin/ping', now: fake.now, wait: fake.wait },
        () => {
          echoes += 1;
          if (echoes === 5) controller.abort();
        },
      ),
    ).rejects.toBeDefined();
    expect(echoes).toBe(5);
  });

  it('refuses to run without a ping command', async () => {
    await expect(
      runPing(
        v4,
        1,
        new AbortController().signal,
        { run: async () => ({ code: 0, stdout: '' }), platform: 'linux', ping: null },
        () => undefined,
      ),
    ).rejects.toThrow();
  });
});
