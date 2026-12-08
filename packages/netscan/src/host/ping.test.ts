import { describe, expect, it } from 'vitest';
import { parseIpv4 } from '../shared/ipv4';
import { createPinger, parsePingRtt, pingAnswered, pingArgs, pingCandidates } from './ping';

const ip = parseIpv4('192.168.1.7') as number;

describe('ping', () => {
  it('builds per-OS arguments with one echo and a short timeout', () => {
    expect(pingArgs('win32', ip)).toEqual(['-n', '1', '-w', '1000', '192.168.1.7']);
    expect(pingArgs('darwin', ip)).toEqual(['-n', '-c', '1', '-W', '1000', '192.168.1.7']);
    expect(pingArgs('linux', ip)).toEqual(['-n', '-c', '1', '-W', '1', '192.168.1.7']);
  });

  it('uses absolute paths', () => {
    expect(pingCandidates('win32', { SystemRoot: 'D:\\Win' })).toEqual([
      'D:\\Win\\System32\\PING.EXE',
    ]);
    expect(pingCandidates('darwin', {})).toEqual(['/sbin/ping']);
    expect(pingCandidates('linux', {}).every((path) => path.startsWith('/'))).toBe(true);
  });

  it('judges by exit code, and on Windows also needs a TTL', () => {
    expect(pingAnswered('linux', 0, '')).toBe(true);
    expect(pingAnswered('linux', 1, '')).toBe(false);
    expect(pingAnswered('darwin', 2, '')).toBe(false);
    expect(pingAnswered('linux', null, '')).toBe(false);
    expect(pingAnswered('win32', 0, 'Antwort von 192.168.1.7: Bytes=32 Zeit<1ms TTL=64')).toBe(
      true,
    );
    expect(pingAnswered('win32', 0, 'Reply from 192.168.1.2: Destination host unreachable.')).toBe(
      false,
    );
  });

  it('reads the round trip without relying on localized words', () => {
    expect(parsePingRtt('64 bytes from 192.168.1.7: icmp_seq=0 ttl=64 time=3.412 ms')).toBe(3.412);
    expect(parsePingRtt('Antwort von 192.168.1.7: Bytes=32 Zeit=12ms TTL=64')).toBe(12);
    expect(parsePingRtt('Réponse de 192.168.1.7 : octets=32 temps<1ms TTL=64')).toBe(1);
    expect(parsePingRtt('no reply')).toBeNull();
  });

  it('is null when the OS has no ping, and measures a reply otherwise', async () => {
    const run = async () => ({ code: 0, stdout: '64 bytes from 192.168.1.7: ttl=64 time=2 ms' });
    expect(await createPinger(run, 'linux', {}, async () => null)).toBeNull();
    const pinger = await createPinger(run, 'linux', {}, async (paths) => paths[0] ?? null);
    expect(await pinger?.(ip, new AbortController().signal)).toEqual({ alive: true, rttMs: 2 });
  });
});
