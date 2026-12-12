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
