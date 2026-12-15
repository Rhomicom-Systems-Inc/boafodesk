import {
  dnsNameSchema,
  hostNameSchema,
  ipAddressSchema,
  NET_TOOLS_MAX_PORTS,
  netTargetSchema,
} from '@boafodesk/contracts';
import { parsePortList } from '../../shared/port-list';

/** A checked input value, or the key of the message that says what is wrong. */
export type Checked<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const fail = (error: string): Checked<never> => ({ ok: false, error });

/** Trims, and removes the brackets around an IPv6 address such as "[2001:db8::1]". */
export function cleanHost(text: string): string {
  const trimmed = text.trim();
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1).trim() : trimmed;
}

/** An address or host name for ping, traceroute, port check and TLS. */
export function checkTarget(text: string): Checked<string> {
  const value = cleanHost(text);
  if (value === '') return fail('nt.error.targetRequired');
  return netTargetSchema.safeParse(value).success ? ok(value) : fail('nt.error.targetInvalid');
}

/** A name to look up, or an address for a reverse lookup. */
export function checkDnsName(text: string): Checked<string> {
  const value = cleanHost(text);
  if (value === '') return fail('nt.error.nameRequired');
  return dnsNameSchema.safeParse(value).success ? ok(value) : fail('nt.error.nameInvalid');
}

/** The DNS server: empty means the system server. */
export function checkServer(text: string): Checked<string | null> {
  const value = cleanHost(text);
  if (value === '') return ok(null);
  return ipAddressSchema.safeParse(value).success ? ok(value) : fail('nt.error.serverInvalid');
}

/** The SNI name of the TLS page: empty means none. */
export function checkServerName(text: string): Checked<string | null> {
  const value = text.trim();
  if (value === '') return ok(null);
  return hostNameSchema.safeParse(value).success ? ok(value) : fail('nt.error.serverNameInvalid');
}

export function isIpAddress(text: string): boolean {
  return ipAddressSchema.safeParse(cleanHost(text)).success;
}

/** The ports text, checked the way main will: a valid list of at most NET_TOOLS_MAX_PORTS ports. */
export function checkPorts(text: string): Checked<{ text: string; count: number }> {
  const parsed = parsePortList(text);
  if (!parsed.ok) return fail('nt.error.portsInvalid');
  if (parsed.ports.length > NET_TOOLS_MAX_PORTS) return fail('nt.error.portsTooMany');
  return ok({ text: text.trim(), count: parsed.ports.length });
}

/** A whole number from text, or null. */
export function parseWhole(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}
