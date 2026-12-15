import { z } from 'zod';
import type { BoafodeskApi } from './ipc';
import type { SettingDefinition } from './register';
import type { WorkbenchServices } from './workbench';

/**
 * Addresses that open a tool (M5.10): ssh://, sftp://, ftp://, ftps://,
 * vnc://, http:// and https://, plus `user@host` (SSH) and a bare host for
 * which the user picks the kind. The parser here is strict on purpose: it
 * refuses what a lenient URL parser would quietly repair, so the host shown
 * to the user is the host the app connects to.
 */
export const LINK_KINDS = ['ssh', 'sftp', 'ftp', 'ftps', 'vnc', 'http', 'https'] as const;
export const linkKindSchema = z.enum(LINK_KINDS);
export type LinkKind = z.infer<typeof linkKindSchema>;

/** How one kind of address looks and which tab kind opens it. */
export interface AddressForm {
  /** The tab kind id that opens this address. */
  tabKind: string;
  defaultPort: number;
  /** `allowed`: the user name is kept. `dropped`: any user part is removed. */
  user: 'allowed' | 'dropped';
  /** `none`: only an empty path or `/`. `dir`: a remote folder. `web`: a web path. */
  path: 'none' | 'dir' | 'web';
}

/**
 * One entry per kind. A new kind (rdp, telnet) adds its scheme to LINK_KINDS
 * and its form here, and the parser, Connect to and the tests pick it up.
 */
export const ADDRESS_FORMS: Readonly<Record<LinkKind, AddressForm>> = {
  ssh: { tabKind: 'ssh', defaultPort: 22, user: 'allowed', path: 'none' },
  sftp: { tabKind: 'transfer', defaultPort: 22, user: 'allowed', path: 'dir' },
  ftp: { tabKind: 'transfer', defaultPort: 21, user: 'allowed', path: 'dir' },
  ftps: { tabKind: 'transfer', defaultPort: 21, user: 'allowed', path: 'dir' },
  vnc: { tabKind: 'vnc', defaultPort: 5900, user: 'dropped', path: 'none' },
  http: { tabKind: 'api-request', defaultPort: 80, user: 'dropped', path: 'web' },
  https: { tabKind: 'api-request', defaultPort: 443, user: 'dropped', path: 'web' },
};

/** Longest address accepted, in characters. */
export const LINK_ADDRESS_MAX = 2048;
/** ftps:// on this port means implicit TLS; on any other port, explicit. */
export const FTPS_IMPLICIT_PORT = 990;

const USER_PATTERN = /^[A-Za-z0-9._+][A-Za-z0-9._+-]{0,63}$/;
const LABEL_PATTERN = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;
const IPV4_PART = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_PATTERN = new RegExp(`^${IPV4_PART}(?:\\.${IPV4_PART}){3}$`);
const SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
const CONTROL_PATTERN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export const linkParseErrorSchema = z.enum([
  'empty',
  'too-long',
  'control',
  'space',
  'backslash',
  'percent',
  'scheme',
  'kind',
  'user',
  'host',
  'port',
  'path',
  'query',
]);
export type LinkParseError = z.infer<typeof linkParseErrorSchema>;

export interface LinkAddress {
  kind: LinkKind;
  /** Lowercase ASCII. IDN hosts as punycode. IPv6 without brackets. */
  host: string;
  port: number;
  user: string | null;
  /** '' or a path starting with '/'. Never a query or fragment. */
  path: string;
}

export type LinkParseResult =
  | {
      ok: true;
      address: LinkAddress;
      /** A password was in the address and was removed. */
      credentialsStripped: boolean;
      /** A web address had a query or fragment, removed. */
      queryDropped: boolean;
    }
  | { ok: false; error: LinkParseError };

function isIpv4(text: string): boolean {
  return IPV4_PATTERN.test(text);
}

function isIpv6(text: string): boolean {
  if (!/^[0-9a-f:.]+$/.test(text)) return false;
  const halves = text.split('::');
  if (halves.length > 2) return false;
  const split = (part: string): string[] => (part === '' ? [] : part.split(':'));
  const head = split(halves[0] ?? '');
  const tail = halves.length === 2 ? split(halves[1] ?? '') : [];
  const last = halves.length === 2 ? tail : head;
  let groups = 0;
  for (const [index, group] of [...head, ...tail].entries()) {
    const isLast = index === head.length + tail.length - 1 && last.length > 0;
    if (isLast && group.includes('.')) {
      if (!isIpv4(group)) return false;
      groups += 2;
    } else if (/^[0-9a-f]{1,4}$/.test(group)) {
      groups += 1;
    } else {
      return false;
    }
  }
  return halves.length === 2 ? groups < 8 : groups === 8;
}

function isHostname(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  const labels = host.split('.');
  if (!labels.every((label) => LABEL_PATTERN.test(label))) return false;
  // A host that looks numeric must be a plain dotted quad: no octal, hex or short forms.
  const last = labels[labels.length - 1] ?? '';
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(last)) return isIpv4(host);
  return true;
}

/** Lowercases and checks a host; converts an IDN to punycode. Null if refused. */
function normalizeHost(raw: string, bracketed: boolean): string | null {
  if (bracketed) {
    const host = raw.toLowerCase();
    return isIpv6(host) ? host : null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(raw)) {
    let ascii: string;
    try {
      ascii = new URL(`http://${raw}/`).hostname;
    } catch {
      return null;
    }
    // A Unicode host that turns into an IP address is refused: it hides what it is.
    if (isIpv4(ascii) || ascii.startsWith('[')) return null;
    return isHostname(ascii) ? ascii : null;
  }
  const host = raw.toLowerCase();
  return isHostname(host) ? host : null;
}

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Parses an address. `bareKind` is the kind for an address without a scheme;
 * without it `user@host` is SSH and a bare host is refused with 'kind'.
 */
export function parseAddress(text: string, bareKind?: LinkKind): LinkParseResult {
  const fail = (error: LinkParseError): LinkParseResult => ({ ok: false, error });
  if (text.length === 0) return fail('empty');
  if (text.length > LINK_ADDRESS_MAX) return fail('too-long');
  if (CONTROL_PATTERN.test(text)) return fail('control');
  if (/\s/.test(text)) return fail('space');
  if (text.includes('\\')) return fail('backslash');

  let kind: LinkKind;
  let rest: string;
  const scheme = SCHEME_PATTERN.exec(text);
  if (scheme) {
    const parsed = linkKindSchema.safeParse(scheme[1]?.toLowerCase());
    if (!parsed.success) return fail('scheme');
    kind = parsed.data;
    rest = text.slice(scheme[0].length);
  } else {
    if (text.includes('://')) return fail('scheme');
    if (/[?#]/.test(text)) return fail('query');
    if (text.includes('/')) return fail('path');
    if (bareKind) kind = bareKind;
    else if (text.includes('@')) kind = 'ssh';
    else return fail('kind');
    rest = text;
  }
  const form = ADDRESS_FORMS[kind];

  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const afterAuthority = end === -1 ? '' : rest.slice(end);
  const queryStart = afterAuthority.search(/[?#]/);
  const rawPath = queryStart === -1 ? afterAuthority : afterAuthority.slice(0, queryStart);
  const queryDropped = queryStart !== -1;
  if (queryDropped && form.path !== 'web') return fail('query');

  const at = authority.lastIndexOf('@');
  const userInfo = at === -1 ? null : authority.slice(0, at);
  const hostPort = at === -1 ? authority : authority.slice(at + 1);
  let user: string | null = null;
  let credentialsStripped = false;
  if (userInfo !== null) {
    const colon = userInfo.indexOf(':');
    const name = colon === -1 ? userInfo : userInfo.slice(0, colon);
    credentialsStripped = colon !== -1;
    if (form.user === 'allowed' && name !== '') {
      if (!USER_PATTERN.test(name)) return fail('user');
      user = name;
    }
  }

  if (hostPort.includes('%')) return fail('percent');
  let rawHost: string;
  let rawPort: string | null = null;
  let bracketed = false;
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close === -1) return fail('host');
    rawHost = hostPort.slice(1, close);
    bracketed = true;
    const after = hostPort.slice(close + 1);
    if (after !== '') {
      if (!after.startsWith(':')) return fail('host');
      rawPort = after.slice(1);
    }
  } else {
    const colons = hostPort.split(':').length - 1;
    if (colons > 1 && !scheme) {
      rawHost = hostPort;
      bracketed = true;
    } else if (colons > 1) {
      return fail('host');
    } else if (colons === 1) {
      rawHost = hostPort.slice(0, hostPort.indexOf(':'));
      rawPort = hostPort.slice(hostPort.indexOf(':') + 1);
    } else {
      rawHost = hostPort;
    }
  }
  if (rawHost === '') return fail('host');
  const host = normalizeHost(rawHost, bracketed);
  if (host === null) return fail('host');
  let port = form.defaultPort;
  if (rawPort !== null) {
    const parsed = parsePort(rawPort);
    if (parsed === null) return fail('port');
    port = parsed;
  }

  let path = rawPath;
  if (form.path === 'none') {
    if (path !== '' && path !== '/') return fail('path');
    path = '';
  } else if (form.path === 'dir') {
    if (path.includes('%')) return fail('path');
    if (path === '/') path = '';
  } else if (path === '') {
    path = '/';
  }

  return { ok: true, address: { kind, host, port, user, path }, credentialsStripped, queryDropped };
}

/** The canonical text of an address. Never holds a password, query or fragment. */
export function formatAddress(address: LinkAddress): string {
  const form = ADDRESS_FORMS[address.kind];
  const host = address.host.includes(':') ? `[${address.host}]` : address.host;
  const port = address.port === form.defaultPort ? '' : `:${address.port}`;
  const user = address.user === null ? '' : `${address.user}@`;
  return `${address.kind}://${user}${host}${port}${address.path}`;
}

/** The FTP security an ftp:// or ftps:// address asks for. */
export function ftpsSecurity(address: LinkAddress): 'none' | 'explicit' | 'implicit' {
  if (address.kind === 'ftp') return 'none';
  return address.port === FTPS_IMPLICIT_PORT ? 'implicit' : 'explicit';
}

/** A parsed address. Only canonical addresses pass: formatting and parsing it again gives it back. */
export const linkAddressSchema = z
  .object({
    kind: linkKindSchema,
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    user: z.string().regex(USER_PATTERN).nullable(),
    path: z.string().max(LINK_ADDRESS_MAX),
  })
  .strict()
  .refine((address) => {
    const again = parseAddress(formatAddress(address));
    return (
      again.ok &&
      !again.credentialsStripped &&
      !again.queryDropped &&
      JSON.stringify(again.address) === JSON.stringify(address)
    );
  }, 'Not a canonical address');

/** A saved session (SSH profile, transfer site or VNC profile) main matched to an address. */
export const savedSessionRefSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().max(256),
});
export type SavedSessionRef = z.infer<typeof savedSessionRefSchema>;

/**
 * What main made of an address. `session` is set only when exactly one saved
 * session matches host, port and user (see 0034); then the tab may connect at
 * once. `tunnel` suggests the saved SSH session for a VNC host.
 */
export const linkResolutionSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    address: linkAddressSchema,
    text: z.string().max(LINK_ADDRESS_MAX),
    credentialsStripped: z.boolean(),
    queryDropped: z.boolean(),
    session: savedSessionRefSchema.nullable(),
    tunnel: savedSessionRefSchema.nullable(),
  }),
  z.object({ ok: z.literal(false), error: linkParseErrorSchema }),
]);
export type LinkResolution = z.infer<typeof linkResolutionSchema>;
export type ResolvedLink = Extract<LinkResolution, { ok: true }>;

/** Tab init for a tab opened from an address. */
export interface LinkTabInit {
  link: ResolvedLink;
}

/** Reads `{ link }` from a tab init, or null when the init is something else. */
export function linkFromInit(init: unknown): ResolvedLink | null {
  const parsed = z.object({ link: linkResolutionSchema }).safeParse(init);
  if (!parsed.success || !parsed.data.link.ok) return null;
  return parsed.data.link;
}

/** One entry of the Connect to recent list. Canonical text, never a password or query. */
export const recentAddressSchema = z.object({
  text: z.string().min(1).max(LINK_ADDRESS_MAX),
  kind: linkKindSchema,
});
export type RecentAddress = z.infer<typeof recentAddressSchema>;
export const MAX_RECENT_ADDRESSES = 15;

export const LINKS_RECENT_ENABLED_KEY = 'links.recentEnabled';
/** Off clears the Connect to recent list and stops adding to it. */
export const linksRecentEnabledSetting: SettingDefinition<boolean> = {
  key: LINKS_RECENT_ENABLED_KEY,
  titleKey: 'settings:recentAddresses',
  schema: z.boolean(),
  defaultValue: true,
};

/** What a running forward offers (built in main from its own forward table). */
export const forwardLinkSchema = z.object({
  kind: z.enum(['http', 'socks']),
  text: z.string().min(1).max(LINK_ADDRESS_MAX),
});
export type ForwardLink = z.infer<typeof forwardLinkSchema>;

/**
 * Resolves an address in main and opens it in its tab kind. Shows a status
 * message when a password, query or fragment was removed, or when the address
 * is refused. Sends nothing to the host itself: the tab decides that, and it
 * connects at once only for a matching saved session.
 */
export async function openAddress(
  services: WorkbenchServices,
  api: Pick<BoafodeskApi, 'invoke'>,
  request: { text: string; kind?: LinkKind; remember: boolean },
): Promise<LinkResolution> {
  const result = await api.invoke('link:resolve', request);
  if (!result.ok) {
    services.showStatus(services.translate(`workspace:links.error.${result.error}`));
    return result;
  }
  const init: LinkTabInit = { link: result };
  services.openTab(ADDRESS_FORMS[result.address.kind].tabKind, init);
  if (result.credentialsStripped) {
    services.showStatus(services.translate('workspace:links.passwordRemoved'));
  } else if (result.queryDropped) {
    services.showStatus(services.translate('workspace:links.queryRemoved'));
  }
  return result;
}
