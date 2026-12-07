import type { NetworkKind } from '@kentedesk/contracts';
import { CommandError, type CommandRunner } from './exec';
import type { PowerShellSession } from './powershell';
import type { NetworkProbe } from './protocol';

/** Finds the network in use. Resolves with null when there is no default route. One per OS. */
export interface NetworkProber {
  probe(): Promise<NetworkProbe | null>;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^[0-9a-f:]+(%[\w.-]+)?$/i;

export const isIpAddress = (value: string): boolean => IPV4.test(value) || IPV6.test(value);

/**
 * Lower-case, colon-separated, two digits per byte. macOS prints "a:b:c..."
 * without leading zeros and Windows uses dashes. Null for anything that is
 * not a usable unicast MAC (incomplete entries, all zeros, broadcast).
 */
export function normalizeMac(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parts = raw.trim().toLowerCase().split(/[:-]/);
  if (parts.length !== 6 || parts.some((part) => !/^[0-9a-f]{1,2}$/.test(part))) return null;
  const mac = parts.map((part) => part.padStart(2, '0')).join(':');
  if (mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff') return null;
  return mac;
}

/** Interface names of tunnels. A default route through one means a VPN is on. */
export const isVpnInterface = (name: string): boolean =>
  /^(utun|tun|tap|wg|ppp|ipsec|tailscale|zt)/i.test(name);

/**
 * macOS has no metered flag without a native addon (decision 0012 item 3).
 * An iPhone hotspot hands out 172.20.10.0/28 and many Android hotspots use
 * 192.168.43.1 as gateway, so those count as metered; anything else is unknown.
 */
export function macMeteredHeuristic(gatewayIp: string | null): boolean | null {
  if (!gatewayIp) return null;
  if (gatewayIp === '192.168.43.1') return true;
  const match = IPV4.exec(gatewayIp);
  if (match && match[1] === '172' && match[2] === '20' && match[3] === '10') {
    if (Number(match[4]) < 16) return true;
  }
  return null;
}

// ---- macOS ----

/** Parses `route -n get default`. Null when there is no default route. */
export function parseMacRoute(
  text: string,
): { gateway: string | null; interfaceName: string } | null {
  let gateway: string | null = null;
  let interfaceName: string | null = null;
  for (const line of text.split('\n')) {
    const match = /^\s*(gateway|interface):\s*(\S+)\s*$/.exec(line);
    if (!match) continue;
    if (match[1] === 'gateway') gateway = match[2] ?? null;
    else interfaceName = match[2] ?? null;
  }
  if (!interfaceName) return null;
  return { gateway: gateway && isIpAddress(gateway) ? gateway : null, interfaceName };
}

/** Parses `arp -n <ip>`: "? (192.168.1.1) at 5c:a6:e6:d6:db:1 on en0 ifscope [ethernet]". */
export function parseMacArp(text: string): string | null {
  const match = /\sat\s+(\S+)/.exec(text);
  return normalizeMac(match?.[1]);
}

/**
 * Parses the top level of `ipconfig getsummary <if>`. macOS 14 and later
 * print "<redacted>" for the SSID to apps without Location Services.
 */
export function parseMacSummary(text: string): { kind: NetworkKind | null; ssid: string | null } {
  let kind: NetworkKind | null = null;
  let ssid: string | null = null;
  for (const line of text.split('\n')) {
    // Two spaces: keys of the outer dictionary only.
    const match = /^ {2}(\w+) : (.*)$/.exec(line);
    if (!match) continue;
    const value = (match[2] ?? '').trim();
    if (match[1] === 'InterfaceType') {
      const type = value.toLowerCase();
      kind =
        type === 'wifi'
          ? 'wifi'
          : type === 'ethernet'
            ? 'ethernet'
            : type === 'cellular'
              ? 'cellular'
              : 'other';
    } else if (match[1] === 'SSID' && value && value !== '<redacted>') {
      ssid = value;
    }
  }
  return { kind, ssid };
}

const isNoRoute = (error: unknown): boolean =>
  error instanceof CommandError && /not in table/i.test(error.stderr);

export function macProber(run: CommandRunner): NetworkProber {
  return {
    async probe() {
      let routeText: string;
      try {
        routeText = await run('route', ['-n', 'get', 'default']);
      } catch (error) {
        if (isNoRoute(error)) return null;
        throw error;
      }
      const route = parseMacRoute(routeText);
      if (!route) return null;
      const vpn = isVpnInterface(route.interfaceName);
      let gatewayMac: string | null = null;
      if (route.gateway && !vpn) {
        gatewayMac = parseMacArp(await run('arp', ['-n', route.gateway]).catch(() => ''));
      }
      const summary = parseMacSummary(
        await run('ipconfig', ['getsummary', route.interfaceName]).catch(() => ''),
      );
      return {
        kind: summary.kind ?? (vpn ? 'other' : 'unknown'),
        interfaceName: route.interfaceName,
        gatewayMac,
        gatewayIp: route.gateway,
        ssid: summary.ssid,
        metered: macMeteredHeuristic(route.gateway),
        vpn,
      };
    },
  };
}

// ---- Linux ----

/** Parses `ip route show default`, picking the route with the lowest metric. */
export function parseLinuxRoute(
  text: string,
): { gateway: string | null; interfaceName: string } | null {
  let best: { gateway: string | null; interfaceName: string; metric: number } | null = null;
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] !== 'default') continue;
    const value = (key: string): string | null => {
      const index = fields.indexOf(key);
      return index >= 0 ? (fields[index + 1] ?? null) : null;
    };
    const interfaceName = value('dev');
    if (!interfaceName) continue;
    const via = value('via');
    const metric = Number(value('metric') ?? 0);
    if (!best || metric < best.metric) {
      best = { gateway: via && isIpAddress(via) ? via : null, interfaceName, metric };
    }
  }
  return best && { gateway: best.gateway, interfaceName: best.interfaceName };
}

/** Parses `ip neigh show <ip> dev <if>`: "192.168.1.1 lladdr 5c:a6:e6:d6:db:11 REACHABLE". */
export function parseLinuxNeighbor(text: string): string | null {
  const match = /\blladdr\s+(\S+)/.exec(text);
  return normalizeMac(match?.[1]);
}

/** Parses `nmcli -t -f GENERAL.TYPE,GENERAL.METERED device show <if>`. */
export function parseNmcliDevice(text: string): {
  kind: NetworkKind | null;
  metered: boolean | null;
} {
  let kind: NetworkKind | null = null;
  let metered: boolean | null = null;
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    if (key === 'GENERAL.TYPE') {
      kind =
        value === 'wifi'
          ? 'wifi'
          : value === 'ethernet'
            ? 'ethernet'
            : value === 'gsm' || value === 'cdma' || value === 'modem'
              ? 'cellular'
              : 'other';
    } else if (key === 'GENERAL.METERED') {
      metered = parseNmcliMetered(value);
    }
  }
  return { kind, metered };
}

/** nmcli prints yes, no, unknown, and "yes (guessed)" or "guess-yes" for guesses. */
export function parseNmcliMetered(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (['yes', 'guess-yes', 'yes (guessed)'].includes(normalized)) return true;
  if (['no', 'guess-no', 'no (guessed)'].includes(normalized)) return false;
  return null;
}

/** Parses `nmcli -t -f ACTIVE,SSID device wifi list ifname <if> --rescan no`. */
export function parseNmcliActiveSsid(text: string): string | null {
  for (const line of text.split('\n')) {
    if (!line.startsWith('yes:')) continue;
    // Terse mode escapes ":" and "\" in values with a backslash.
    const ssid = line.slice(4).replace(/\\(.)/g, '$1');
    return ssid || null;
  }
  return null;
}

/** Kind from the interface name, for systems without NetworkManager. */
export function linuxKindFromName(name: string): NetworkKind {
  if (/^(wl|wlan|ath|ra)/.test(name)) return 'wifi';
  if (/^(en|eth)/.test(name)) return 'ethernet';
  if (/^(ww|wwan|rmnet|usb)/.test(name)) return 'cellular';
  return 'other';
}

export function linuxProber(run: CommandRunner): NetworkProber {
  return {
    async probe() {
      const route = parseLinuxRoute(await run('ip', ['route', 'show', 'default']));
      if (!route) return null;
      const vpn = isVpnInterface(route.interfaceName);
      let gatewayMac: string | null = null;
      if (route.gateway && !vpn) {
        gatewayMac = parseLinuxNeighbor(
          await run('ip', ['neigh', 'show', route.gateway, 'dev', route.interfaceName]).catch(
            () => '',
          ),
        );
      }
      // nmcli is missing on systems without NetworkManager; fall back to the name.
      const device = await run('nmcli', [
        '-t',
        '-f',
        'GENERAL.TYPE,GENERAL.METERED',
        'device',
        'show',
        route.interfaceName,
      ])
        .then(parseNmcliDevice)
        .catch(() => ({ kind: null, metered: null }));
      const kind = device.kind ?? (vpn ? 'other' : linuxKindFromName(route.interfaceName));
      let ssid: string | null = null;
      if (kind === 'wifi') {
        ssid = await run('nmcli', [
          '-t',
          '-f',
          'ACTIVE,SSID',
          'device',
          'wifi',
          'list',
          'ifname',
          route.interfaceName,
          '--rescan',
          'no',
        ])
          .then(parseNmcliActiveSsid)
          .catch(() => null);
      }
      return {
        kind,
        interfaceName: route.interfaceName,
        gatewayMac,
        gatewayIp: route.gateway,
        ssid,
        metered: device.metered,
        vpn,
      };
    },
  };
}

// ---- Windows ----

/**
 * Prints one JSON object for the default route, or "null". The connection
 * profile name is the SSID on Wi-Fi. The cost comes from the WinRT network
 * information API, which Windows PowerShell 5.1 can load directly.
 */
export const WINDOWS_PROBE_SCRIPT = [
  "$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1;",
  "if (-not $r) { 'null' } else {",
  '$a = Get-NetAdapter -InterfaceIndex $r.ifIndex -ErrorAction SilentlyContinue;',
  '$n = Get-NetNeighbor -IPAddress $r.NextHop -InterfaceIndex $r.ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1;',
  '$p = Get-NetConnectionProfile -InterfaceIndex $r.ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1;',
  '$cost = $null;',
  'try { [void][Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime];',
  '$c = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile();',
  'if ($c) { $cost = $c.GetConnectionCost().NetworkCostType.ToString() } } catch { };',
  '[pscustomobject]@{ name = $a.Name; description = $a.InterfaceDescription; media = $a.PhysicalMediaType; gateway = $r.NextHop; mac = $n.LinkLayerAddress; profile = $p.Name; cost = $cost } | ConvertTo-Json -Compress',
  '}',
].join(' ');

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/** Maps the WinRT NetworkCostType: Unrestricted is unmetered, Fixed and Variable are metered. */
export function windowsCostToMetered(cost: string | null): boolean | null {
  if (cost === 'Unrestricted') return false;
  if (cost === 'Fixed' || cost === 'Variable') return true;
  return null;
}

export function windowsKind(media: string | null, description: string | null): NetworkKind {
  const text = `${media ?? ''} ${description ?? ''}`.toLowerCase();
  if (/802\.11|wireless lan|wi-?fi/.test(text)) return 'wifi';
  if (/wireless wan|mobile broadband|cellular|wwan/.test(text)) return 'cellular';
  if (/802\.3|ethernet/.test(text)) return 'ethernet';
  return 'other';
}

/** Parses the output of WINDOWS_PROBE_SCRIPT. */
export function parseWindowsProbe(text: string): NetworkProbe | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed === 'null') return null;
  const value: unknown = JSON.parse(trimmed);
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const name = str(record['name']);
  const description = str(record['description']);
  const vpn =
    (name !== null && isVpnInterface(name)) ||
    /vpn|wireguard|tap-|tunnel|openvpn|wintun/i.test(description ?? '');
  const kind = vpn ? 'other' : windowsKind(str(record['media']), description);
  const gateway = str(record['gateway']);
  return {
    kind,
    interfaceName: name,
    gatewayMac: vpn ? null : normalizeMac(str(record['mac'])),
    gatewayIp: gateway && isIpAddress(gateway) ? gateway : null,
    ssid: kind === 'wifi' ? str(record['profile']) : null,
    metered: windowsCostToMetered(str(record['cost'])),
    vpn,
  };
}

export function windowsProber(shell: PowerShellSession): NetworkProber {
  return { probe: async () => parseWindowsProbe(await shell.run(WINDOWS_PROBE_SCRIPT)) };
}
