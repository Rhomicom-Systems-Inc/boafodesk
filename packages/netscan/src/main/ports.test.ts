import { describe, expect, it } from 'vitest';
import {
  COMMON_PORTS,
  MAX_CUSTOM_PORTS,
  parsePortList,
  profilePorts,
  serviceName,
  toOpenPorts,
} from './ports';

describe('ports', () => {
  it('parses custom lists with ranges, sorted and unique', () => {
    expect(parsePortList('443, 22 80,22  8000-8003')).toEqual({
      ok: true,
      ports: [22, 80, 443, 8000, 8001, 8002, 8003],
    });
    expect(parsePortList('65535')).toEqual({ ok: true, ports: [65535] });
  });

  it('refuses bad ports and lists that are too long', () => {
    for (const bad of ['0', '65536', 'http', '22-', '-22', '80-22', '1-2-3', '022', ' ', '1.5']) {
      expect(parsePortList(bad).ok, bad).toBe(false);
    }
    expect(parsePortList(`1-${MAX_CUSTOM_PORTS}`).ok).toBe(true);
    expect(parsePortList(`1-${MAX_CUSTOM_PORTS + 1}`).ok).toBe(false);
    expect(parsePortList(`1-4000, 5000-5200`).ok).toBe(false);
  });

  it('resolves profiles', () => {
    expect(profilePorts({ kind: 'none' })).toEqual({ ok: true, ports: [] });
    expect(profilePorts({ kind: 'common' })).toEqual({ ok: true, ports: COMMON_PORTS });
    const full = profilePorts({ kind: 'full' });
    expect(full.ok && full.ports.length).toBe(65535);
    expect(full.ok && [full.ports[0], full.ports.at(-1)]).toEqual([1, 65535]);
    expect(COMMON_PORTS).toEqual(expect.arrayContaining([22, 80, 443, 445, 3389, 631, 9100]));
  });

  it('names well-known services', () => {
    expect(serviceName(22)).toBe('ssh');
    expect(serviceName(3389)).toBe('rdp');
    expect(serviceName(4)).toBeNull();
    expect(toOpenPorts([443, 22, 22, 4])).toEqual([
      { port: 4, service: null },
      { port: 22, service: 'ssh' },
      { port: 443, service: 'https' },
    ]);
  });
});
