/** Most ports a custom list may name. */
export const MAX_CUSTOM_PORTS = 4096;

export type ParsedPorts = { ok: true; ports: number[] } | { ok: false; error: string };

const PORT = /^(6553[0-5]|655[0-2]\d|65[0-4]\d\d|6[0-4]\d{3}|[1-5]\d{4}|[1-9]\d{0,3})$/;

/** Parses "22, 80, 8000-8100". Ports are 1 to 65535, at most MAX_CUSTOM_PORTS of them. */
export function parsePortList(text: string): ParsedPorts {
  const tokens = text.split(/[\s,]+/).filter((token) => token !== '');
  if (tokens.length === 0) return { ok: false, error: 'Enter at least one port.' };
  const ports = new Set<number>();
  for (const token of tokens) {
    const [first, last, extra] = token.split('-');
    if (
      extra !== undefined ||
      !first ||
      !PORT.test(first) ||
      (last !== undefined && !PORT.test(last))
    ) {
      return { ok: false, error: `"${token.slice(0, 32)}" is not a port or port range.` };
    }
    const start = Number(first);
    const end = last === undefined ? start : Number(last);
    if (end < start) return { ok: false, error: `"${token.slice(0, 32)}" ends before it starts.` };
    if (end - start + 1 > MAX_CUSTOM_PORTS) {
      return { ok: false, error: `A custom list covers at most ${MAX_CUSTOM_PORTS} ports.` };
    }
    for (let port = start; port <= end; port += 1) ports.add(port);
    if (ports.size > MAX_CUSTOM_PORTS) {
      return { ok: false, error: `A custom list covers at most ${MAX_CUSTOM_PORTS} ports.` };
    }
  }
  return { ok: true, ports: [...ports].sort((a, b) => a - b) };
}
