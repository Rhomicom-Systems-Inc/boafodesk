import type { SecretStore, VncRoute } from '@boafodesk/contracts';
import { z } from 'zod';

/** Where a session connects: the VNC server as the route sees it. */
export interface VncEndpoint {
  readonly host: string;
  readonly port: number;
  readonly route: VncRoute;
}

/** Host and port of a saved SSH profile, or null if it no longer exists. */
export type SshProfileLookup = (
  sshProfileId: string,
) => Promise<{ host: string; port: number } | null>;

export const passwordKey = (profileId: string): string => `vnc:${profileId}:password`;

/** What the vault holds under passwordKey: the password and the target it was saved for. */
const storedSchema = z.object({ password: z.string().max(4096), target: z.string() });

/**
 * A canonical string for the place a password is sent to: the VNC host and
 * port, and for the SSH route the SSH profile and that profile's host and
 * port. A saved password is sent on its own only when this string still
 * matches, so editing a profile, or the SSH profile its route goes through,
 * never sends it somewhere new. Null when the SSH profile is gone.
 */
export async function targetBinding(
  endpoint: VncEndpoint,
  lookup: SshProfileLookup,
): Promise<string | null> {
  if (endpoint.route.kind === 'direct') {
    return JSON.stringify(['direct', endpoint.host, endpoint.port]);
  }
  const ssh = await lookup(endpoint.route.sshProfileId);
  if (!ssh) return null;
  return JSON.stringify([
    'ssh',
    endpoint.host,
    endpoint.port,
    endpoint.route.sshProfileId,
    ssh.host,
    ssh.port,
  ]);
}

/**
 * Host and port of an SSH connection label ("user@host:port", with an IPv6
 * host in brackets), or null when it cannot be read.
 */
export function parseConnectionLabel(label: string): { host: string; port: number } | null {
  const address = label.slice(label.lastIndexOf('@') + 1);
  const colon = address.lastIndexOf(':');
  if (colon <= 0) return null;
  const portText = address.slice(colon + 1);
  if (!/^\d{1,5}$/.test(portText)) return null;
  let host = address.slice(0, colon);
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === '') return null;
  return { host, port: Number(portText) };
}

/**
 * True when a live SSH connection, by its label, goes to the host and port
 * of the SSH profile a saved password was bound to. A null label, or an SSH
 * config alias that resolves to another name, does not match.
 */
export function labelMatches(
  label: string | null,
  ssh: { host: string; port: number } | null,
): boolean {
  if (label === null || ssh === null) return false;
  const parsed = parseConnectionLabel(label);
  const host =
    ssh.host.startsWith('[') && ssh.host.endsWith(']') ? ssh.host.slice(1, -1) : ssh.host;
  return (
    parsed !== null && parsed.host.toLowerCase() === host.toLowerCase() && parsed.port === ssh.port
  );
}

/** True when two endpoints differ in host, port or route. */
export function endpointChanged(a: VncEndpoint, b: VncEndpoint): boolean {
  if (a.host !== b.host || a.port !== b.port || a.route.kind !== b.route.kind) return true;
  return (
    a.route.kind === 'ssh' &&
    b.route.kind === 'ssh' &&
    a.route.sshProfileId !== b.route.sshProfileId
  );
}

export async function storePassword(
  secrets: SecretStore,
  profileId: string,
  password: string,
  target: string,
): Promise<void> {
  await secrets.set(passwordKey(profileId), JSON.stringify({ password, target }));
}

/** The saved password of a profile if it was saved for `target`, else null. */
export async function passwordFor(
  secrets: SecretStore,
  profileId: string,
  target: string,
): Promise<string | null> {
  const raw = await secrets.get(passwordKey(profileId));
  if (raw === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  const parsed = storedSchema.safeParse(json);
  if (!parsed.success || parsed.data.target !== target) return null;
  return parsed.data.password;
}
