import type { SshTarget } from '@kentedesk/contracts';

type HostTarget = Extract<SshTarget, { host: string }>;

const MAX_HOST = 255;
const MAX_USER = 255;

function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

function validHost(host: string): boolean {
  return host.length > 0 && host.length <= MAX_HOST && !/[\s/@[\]\\]/.test(host);
}

/**
 * Parses text typed in the quick connect box: "host", "user@host", "host:port",
 * "user@host:port", "[ipv6]:port", "user@[::1]:2222" and "ssh://user@host:port".
 * A bare name is passed on as a host, so main can resolve it as a Host alias from
 * ~/.ssh/config. Returns null when the text is not a usable target.
 */
export function parseQuickConnect(input: string): HostTarget | null {
  let text = input.trim();
  if (text.toLowerCase().startsWith('ssh://')) text = text.slice('ssh://'.length);
  text = text.replace(/\/+$/, '');
  if (text === '') return null;

  let username: string | undefined;
  const at = text.lastIndexOf('@');
  if (at !== -1) {
    username = text.slice(0, at);
    text = text.slice(at + 1);
    if (username === '' || username.length > MAX_USER || /\s/.test(username)) return null;
  }

  let host: string;
  let port: number | undefined;
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close === -1) return null;
    host = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (rest !== '') {
      if (!rest.startsWith(':')) return null;
      const parsed = parsePort(rest.slice(1));
      if (parsed === null) return null;
      port = parsed;
    }
    if (!host.includes(':')) return null;
  } else {
    const colons = text.split(':').length - 1;
    if (colons === 1) {
      const index = text.indexOf(':');
      host = text.slice(0, index);
      const parsed = parsePort(text.slice(index + 1));
      if (parsed === null) return null;
      port = parsed;
    } else {
      // No colon, or several: a bare IPv6 address without a port.
      host = text;
    }
  }
  if (!validHost(host)) return null;

  return {
    host,
    ...(port !== undefined ? { port } : {}),
    ...(username !== undefined ? { username } : {}),
  };
}

/** "user@host:port" for a host target, with IPv6 hosts in brackets when a port follows. */
export function formatHostTarget(target: HostTarget): string {
  const host = target.host.includes(':') ? `[${target.host}]` : target.host;
  const user = target.username ? `${target.username}@` : '';
  const port = target.port !== undefined ? `:${target.port}` : '';
  return `${user}${host}${port}`;
}
