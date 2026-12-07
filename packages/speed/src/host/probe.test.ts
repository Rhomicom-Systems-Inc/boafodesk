import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CommandError, type CommandRunner } from './exec';
import {
  linuxProber,
  macMeteredHeuristic,
  macProber,
  normalizeMac,
  parseLinuxRoute,
  parseMacSummary,
  parseNmcliActiveSsid,
  parseNmcliMetered,
  parseWindowsProbe,
  windowsProber,
  WINDOWS_PROBE_SCRIPT,
} from './probe';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

/** Answers each command from a table keyed by "file arg arg". Unknown commands fail. */
function runner(table: Record<string, string | Error>): CommandRunner & { calls: string[] } {
  const calls: string[] = [];
  const run = async (file: string, args: readonly string[]): Promise<string> => {
    const key = [file, ...args].join(' ');
    calls.push(key);
    const answer = table[key];
    if (answer === undefined) throw new CommandError(`${file} failed`, 'not found');
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return Object.assign(run, { calls });
}

describe('normalizeMac', () => {
  it('pads, lower-cases and turns dashes into colons', () => {
    expect(normalizeMac('2a:10:4f:a:b:1')).toBe('2a:10:4f:0a:0b:01');
    expect(normalizeMac('2A-10-4F-0A-0B-03')).toBe('2a:10:4f:0a:0b:03');
  });

  it('rejects incomplete, zero and broadcast entries', () => {
    expect(normalizeMac('(incomplete)')).toBeNull();
    expect(normalizeMac('00:00:00:00:00:00')).toBeNull();
    expect(normalizeMac('ff-ff-ff-ff-ff-ff')).toBeNull();
    expect(normalizeMac(null)).toBeNull();
  });
});

describe('macOS probe', () => {
  it('finds the gateway MAC, the kind and the heuristic metered flag', async () => {
    const run = runner({
      'route -n get default': fixture('mac-route-default.txt'),
      'arp -n 192.168.1.1': fixture('mac-arp.txt'),
      'ipconfig getsummary en0': fixture('mac-ipconfig-summary-wifi.txt'),
    });
    expect(await macProber(run).probe()).toEqual({
      kind: 'wifi',
      interfaceName: 'en0',
      gatewayMac: '2a:10:4f:0a:0b:01',
      gatewayIp: '192.168.1.1',
      // Redacted without Location Services.
      ssid: null,
      metered: null,
      vpn: false,
    });
  });

  it('is offline when there is no default route', async () => {
    const run = runner({
      'route -n get default': new CommandError(
        'route failed',
        'route: writing to routing socket: not in table',
      ),
    });
    expect(await macProber(run).probe()).toBeNull();
  });

  it('flags a VPN default route and skips the neighbor lookup', async () => {
    const run = runner({ 'route -n get default': fixture('mac-route-vpn.txt') });
    const probe = await macProber(run).probe();
    expect(probe).toMatchObject({ vpn: true, kind: 'other', gatewayMac: null });
    expect(run.calls.some((call) => call.startsWith('arp'))).toBe(false);
  });

  it('reads an unredacted SSID and the Ethernet kind', () => {
    expect(parseMacSummary('  InterfaceType : WiFi\n  SSID : Cafe Net\n')).toEqual({
      kind: 'wifi',
      ssid: 'Cafe Net',
    });
    expect(parseMacSummary(fixture('mac-ipconfig-summary-ethernet.txt')).kind).toBe('ethernet');
  });

  it('treats hotspot gateways as metered', () => {
    expect(macMeteredHeuristic('172.20.10.1')).toBe(true);
    expect(macMeteredHeuristic('172.20.10.15')).toBe(true);
    expect(macMeteredHeuristic('172.20.10.16')).toBeNull();
    expect(macMeteredHeuristic('192.168.43.1')).toBe(true);
    expect(macMeteredHeuristic('192.168.1.1')).toBeNull();
  });
});

describe('Linux probe', () => {
  it('uses the default route with the lowest metric', () => {
    expect(parseLinuxRoute(fixture('linux-ip-route.txt'))).toEqual({
      gateway: '10.0.0.1',
      interfaceName: 'enp3s0',
    });
    expect(parseLinuxRoute('')).toBeNull();
  });

  it('combines ip and nmcli output', async () => {
    const run = runner({
      'ip route show default': fixture('linux-ip-route.txt'),
      'ip neigh show 10.0.0.1 dev enp3s0': fixture('linux-ip-neigh.txt'),
      'nmcli -t -f GENERAL.TYPE,GENERAL.METERED device show enp3s0':
        fixture('linux-nmcli-device.txt'),
    });
    expect(await linuxProber(run).probe()).toEqual({
      kind: 'ethernet',
      interfaceName: 'enp3s0',
      gatewayMac: '2a:10:4f:0a:0b:02',
      gatewayIp: '10.0.0.1',
      ssid: null,
      metered: false,
      vpn: false,
    });
  });

  it('falls back to the interface name without NetworkManager and reads the SSID with it', async () => {
    const without = runner({
      'ip route show default': 'default via 192.168.1.1 dev wlan0 proto dhcp metric 600\n',
      'ip neigh show 192.168.1.1 dev wlan0': '192.168.1.1 lladdr 2a:10:4f:0a:0b:04 STALE\n',
    });
    expect(await linuxProber(without).probe()).toMatchObject({
      kind: 'wifi',
      ssid: null,
      metered: null,
    });
    expect(parseNmcliActiveSsid(fixture('linux-nmcli-wifi.txt'))).toBe('Home:Office');
  });

  it('is offline without a default route', async () => {
    expect(await linuxProber(runner({ 'ip route show default': '' })).probe()).toBeNull();
  });

  it('maps nmcli metered values', () => {
    expect(parseNmcliMetered('yes')).toBe(true);
    expect(parseNmcliMetered('guess-yes')).toBe(true);
    expect(parseNmcliMetered('yes (guessed)')).toBe(true);
    expect(parseNmcliMetered('no')).toBe(false);
    expect(parseNmcliMetered('guess-no')).toBe(false);
    expect(parseNmcliMetered('unknown')).toBeNull();
  });
});

describe('Windows probe', () => {
  it('parses Wi-Fi with the profile name as SSID and the WinRT cost', () => {
    expect(parseWindowsProbe(fixture('windows-probe-wifi.json'))).toEqual({
      kind: 'wifi',
      interfaceName: 'Wi-Fi',
      gatewayMac: '2a:10:4f:0a:0b:03',
      gatewayIp: '192.168.1.1',
      ssid: 'Home Office',
      metered: false,
      vpn: false,
    });
  });

  it('flags VPN adapters and metered costs', () => {
    expect(parseWindowsProbe(fixture('windows-probe-vpn.json'))).toMatchObject({
      vpn: true,
      kind: 'other',
      gatewayMac: null,
    });
    const metered = parseWindowsProbe(
      fixture('windows-probe-wifi.json').replace('Unrestricted', 'Fixed'),
    );
    expect(metered?.metered).toBe(true);
  });

  it('is offline when the script prints null', async () => {
    const scripts: string[] = [];
    const prober = windowsProber({
      run: async (script) => {
        scripts.push(script);
        return 'null\n';
      },
      dispose: () => undefined,
    });
    expect(await prober.probe()).toBeNull();
    expect(scripts).toEqual([WINDOWS_PROBE_SCRIPT]);
    expect(WINDOWS_PROBE_SCRIPT).not.toMatch(/[\r\n]/);
  });
});
