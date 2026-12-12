import {
  VNC_DEFAULT_PORT,
  vncHostSchema,
  type VncProfile,
  type VncRoute,
  type VncTarget,
} from '@boafodesk/contracts';

export interface TargetInput {
  readonly host: string;
  readonly port: string;
  /** "direct" or "ssh:<profile id>". */
  readonly route: string;
}

export type TargetCheck =
  | { readonly ok: true; readonly target: Extract<VncTarget, { host: string }> }
  | { readonly ok: false; readonly error: 'host' | 'port' | 'route' };

export function parseRoute(value: string): VncRoute | null {
  if (value === 'direct') return { kind: 'direct' };
  if (value.startsWith('ssh:') && value.length > 4) {
    return { kind: 'ssh', sshProfileId: value.slice(4) };
  }
  return null;
}

export function routeValue(route: VncRoute): string {
  return route.kind === 'direct' ? 'direct' : `ssh:${route.sshProfileId}`;
}

/** Checks what the user typed. An empty port means the default VNC port. */
export function checkTarget(input: TargetInput): TargetCheck {
  const host = vncHostSchema.safeParse(input.host.trim());
  if (!host.success) return { ok: false, error: 'host' };
  const text = input.port.trim();
  const port = text === '' ? VNC_DEFAULT_PORT : /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'port' };
  const route = parseRoute(input.route);
  if (!route) return { ok: false, error: 'route' };
  return { ok: true, target: { host: host.data, port, route } };
}

/** The route a target takes, or null if it names a saved profile that is not in the list. */
export function routeOf(target: VncTarget, profiles: readonly VncProfile[]): VncRoute | null {
  if ('profileId' in target) {
    return profiles.find((profile) => profile.id === target.profileId)?.route ?? null;
  }
  return target.route;
}

/** "host:port" for the text of a status line. */
export function targetLabel(target: VncTarget, profiles: readonly VncProfile[]): string {
  if ('profileId' in target) {
    const profile = profiles.find((item) => item.id === target.profileId);
    return profile ? profile.name : target.profileId;
  }
  return `${target.host}:${target.port}`;
}
