import {
  formatAddress,
  parseAddress,
  type ActiveForward,
  type ForwardLink,
} from '@boafodesk/contracts';

/** Bind addresses that listen on every interface; the link uses loopback instead. */
const WILDCARD_V4 = new Set(['', '*', '0.0.0.0', 'localhost']);
const WILDCARD_V6 = new Set(['::']);

function loopbackFor(bindHost: string): string {
  const host = bindHost.toLowerCase();
  if (WILDCARD_V4.has(host)) return '127.0.0.1';
  if (WILDCARD_V6.has(host)) return '::1';
  return host;
}

/**
 * The address a running forward offers, built from main's own forward table:
 * http://<bind address>:<bound port>/ for a local forward and <bind
 * address>:<port> for a dynamic (SOCKS) one. Null for a remote forward, a
 * forward that is not listening, or a bind address that is not a plain host.
 */
export function forwardLink(forward: ActiveForward): ForwardLink | null {
  if (forward.state !== 'listening' || forward.boundPort === null) return null;
  const { spec } = forward;
  if (spec.type === 'remote') return null;
  const host = loopbackFor(spec.bindHost);
  const authority = host.includes(':') ? `[${host}]` : host;
  const parsed = parseAddress(`${authority}:${forward.boundPort}`, 'http');
  if (!parsed.ok) return null;
  return linkOf(spec.type, parsed.address);
}

function linkOf(
  type: 'local' | 'dynamic',
  address: Parameters<typeof formatAddress>[0],
): ForwardLink {
  if (type === 'local') return { kind: 'http', text: formatAddress(address) };
  const host = address.host.includes(':') ? `[${address.host}]` : address.host;
  return { kind: 'socks', text: `${host}:${address.port}` };
}
