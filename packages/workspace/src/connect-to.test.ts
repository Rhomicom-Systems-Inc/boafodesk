import { describe, expect, it } from 'vitest';
import {
  formatAddress,
  parseAddress,
  unavailableWorkbenchServices,
  type InvokeChannel,
  type LinkResolution,
  type QuickPickItem,
  type QuickPickOptions,
  type RecentAddress,
} from '@boafodesk/contracts';
import { connectTo } from './connect-to';

interface Call {
  channel: InvokeChannel;
  request: unknown;
}

/** Runs Connect to, lets `pick` choose from the items for `query`, and records what happened. */
async function run(
  query: string,
  pick: (items: readonly QuickPickItem<unknown>[]) => unknown,
  options: { recent?: RecentAddress[]; session?: string } = {},
) {
  const calls: Call[] = [];
  const opened: { kind: string; init: unknown }[] = [];
  const status: string[] = [];
  let shown: readonly QuickPickItem<unknown>[] = [];
  const api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      calls.push({ channel, request });
      if (channel === 'link:recent:list') return Promise.resolve(options.recent ?? []);
      if (channel === 'link:recent:clear') return Promise.resolve();
      const { text, kind } = request as { text: string; kind?: 'ssh' };
      const parsed = parseAddress(text, kind);
      const result: LinkResolution = parsed.ok
        ? {
            ...parsed,
            text: formatAddress(parsed.address),
            session: options.session ? { id: 'p1', name: options.session } : null,
            tunnel: null,
          }
        : parsed;
      return Promise.resolve(result);
    },
  } as Parameters<typeof connectTo>[1];
  const services = unavailableWorkbenchServices({
    translate: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
    showStatus: (message) => void status.push(message ?? ''),
    openTab: (kind, init) => {
      opened.push({ kind, init });
      return `tab-${opened.length}`;
    },
    showQuickPick: async <T>(quickPick: QuickPickOptions<T>) => {
      shown = await quickPick.items(query);
      return (pick(shown) ?? null) as T | null;
    },
  });
  await connectTo(services, api);
  return { calls, opened, status, shown: () => shown };
}

const resolves = (calls: Call[]) =>
  calls.filter((call) => call.channel === 'link:resolve').map((call) => call.request);

describe('connectTo', () => {
  it('previews an address without remembering it, then opens it and remembers it', async () => {
    const { calls, opened, shown } = await run(
      'ssh://alice:secret@Host.example:2222',
      (items) => items[0]?.value,
      { session: 'Work' },
    );
    expect(shown()[0]?.label).toBe('ssh://alice@host.example:2222');
    expect(shown()[0]?.detail).toContain('usesSession');
    expect(shown()[0]?.detail).toContain('Work');
    expect(resolves(calls)).toEqual([
      { text: 'ssh://alice:secret@Host.example:2222', remember: false },
      { text: 'ssh://alice:secret@Host.example:2222', remember: true },
    ]);
    expect(opened.map((tab) => tab.kind)).toEqual(['ssh']);
  });

  it('says the tab waits for confirm when no saved session matches', async () => {
    const { shown } = await run('alice@host', () => null);
    expect(shown()[0]?.detail).toContain('workspace:links.noSession');
  });

  it('offers one item per kind for a bare host', async () => {
    const { shown, opened, calls } = await run('nas.local', (items) => items[4]?.value);
    expect(shown().map((item) => item.label)).toEqual([
      'ssh://nas.local',
      'sftp://nas.local',
      'ftp://nas.local',
      'ftps://nas.local',
      'vnc://nas.local',
      'http://nas.local/',
      'https://nas.local/',
    ]);
    expect(opened.map((tab) => tab.kind)).toEqual(['vnc']);
    expect(resolves(calls).at(-1)).toEqual({ text: 'nas.local', kind: 'vnc', remember: true });
  });

  it('shows a refused address and opens nothing when it is picked', async () => {
    const { shown, opened, calls } = await run(
      'ssh://-oProxyCommand=x@host',
      (items) => items[0]?.value,
    );
    expect(shown().map((item) => item.label)).toEqual(['workspace:links.error.user']);
    expect(opened).toEqual([]);
    expect(resolves(calls)).toHaveLength(1);
  });

  it('lists recent addresses and clears them', async () => {
    const recent: RecentAddress[] = [{ text: 'sftp://files.example', kind: 'sftp' }];
    const { shown, calls, status } = await run('', (items) => items.at(-1)?.value, { recent });
    expect(shown().map((item) => item.label)).toEqual([
      'sftp://files.example',
      'workspace:links.clearRecent',
    ]);
    expect(calls.map((call) => call.channel)).toEqual(['link:recent:list', 'link:recent:clear']);
    expect(status).toEqual(['workspace:links.recentCleared']);
  });
});
