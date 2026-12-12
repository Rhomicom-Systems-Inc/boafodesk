export type LocalKind = 'loopback' | 'private' | 'link-local';

function ipv4Kind(host: string): LocalKind | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const [a, b] = [Number(match[1]), Number(match[2])];
  if (a === 127 || host === '0.0.0.0') return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 169 && b === 254) return 'link-local';
  return null;
}

/**
 * Whether the URL points at this computer or a private network: loopback,
 * private (10/8, 172.16/12, 192.168/16, fc00::/7) or link-local addresses,
 * or localhost. null for any other host, and for text that is not a URL.
 * The URL parser has already turned odd spellings (hex, octal, a single
 * integer) into dotted decimal.
 */
export function localTargetKind(url: string): LocalKind | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  const v4 = ipv4Kind(host);
  if (v4) return v4;
  if (!host.startsWith('[')) return null;
  const inner = host.slice(1, -1);
  // The URL parser writes an IPv4-mapped address in hex: ::ffff:7f00:1.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(inner);
  if (mapped?.[1] && mapped[2]) {
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return ipv4Kind(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  if (inner === '::1' || inner === '::') return 'loopback';
  if (/^f[cd][0-9a-f]{2}:/.test(inner)) return 'private';
  if (/^fe[89ab][0-9a-f]:/.test(inner)) return 'link-local';
  return null;
}
