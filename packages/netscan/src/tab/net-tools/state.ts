import { z } from 'zod';
import { addressFamilySchema, dnsRecordTypeSchema, PING_MAX_COUNT } from '@boafodesk/contracts';

export const NET_TOOLS_PAGES = ['ping', 'traceroute', 'dns', 'ports', 'tls', 'subnet'] as const;
export type NetToolsPage = (typeof NET_TOOLS_PAGES)[number];

const text = (max: number) => z.string().max(max).catch('').default('');
const family = addressFamilySchema.catch('auto').default('auto');

/** A page's inputs: an object whose every field has a default, so a bad one never fails the rest. */
function inputs<T extends z.ZodObject>(schema: T) {
  return schema.catch(() => schema.parse({}));
}

/**
 * Saved state of a network tools tab: the page on show and the inputs of
 * every page. Results are never saved. Each field falls back to its default,
 * so state saved by another version never stops the tab from opening.
 */
export const netToolsTabStateSchema = z.object({
  page: z.enum(NET_TOOLS_PAGES).catch('ping').default('ping'),
  ping: inputs(
    z.object({
      target: text(300),
      family,
      count: z.number().int().min(1).max(PING_MAX_COUNT).catch(4).default(4),
      continuous: z.boolean().catch(false).default(false),
    }),
  ),
  traceroute: inputs(z.object({ target: text(300), family })),
  dns: inputs(
    z.object({
      name: text(300),
      type: dnsRecordTypeSchema.catch('A').default('A'),
      server: text(100),
    }),
  ),
  ports: inputs(z.object({ target: text(300), family, ports: text(1024) })),
  tls: inputs(
    z.object({
      target: text(300),
      family,
      port: z.number().int().min(1).max(65535).catch(443).default(443),
      serverName: text(300),
    }),
  ),
  subnet: inputs(z.object({ input: text(300), split: text(8) })),
});
export type NetToolsTabState = z.infer<typeof netToolsTabStateSchema>;

/**
 * What a tab can be opened with: any part of the state, plus `target`, which
 * fills the target of every page that has one (the DNS page takes it as the
 * name to look up).
 */
export type NetToolsTabInit = Partial<NetToolsTabState> & { target?: string };

export function createNetToolsTabState(init?: NetToolsTabInit): NetToolsTabState {
  const { target, ...rest } = init ?? {};
  const state = netToolsTabStateSchema.parse(rest);
  if (typeof target !== 'string' || target.trim() === '') return state;
  const value = target.trim().slice(0, 300);
  state.ping.target = value;
  state.traceroute.target = value;
  state.dns.name = value;
  state.ports.target = value;
  state.tls.target = value;
  return state;
}

/** Never throws: anything that is not an object gives the defaults. */
export function restoreNetToolsTabState(saved: unknown): NetToolsTabState {
  const source = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return netToolsTabStateSchema.parse(source);
}
