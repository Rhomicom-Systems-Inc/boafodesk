import type {
  ActiveTab,
  Command,
  QuickPickItem,
  QuickPickOptions,
  TabInstance,
  WorkbenchServices,
} from '@kentedesk/contracts';
import { unavailableWorkbenchServices } from '@kentedesk/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showCommandPalette, showGoToAnything, type Choice } from './palette';

type Pick = QuickPickOptions<Choice>;

interface Harness {
  services: WorkbenchServices;
  picks: Pick[];
  /** Resolves the open quick pick with the item at `index` of the items for `query`. */
  choose(query: string, index: number): Promise<void>;
  items(query: string): Promise<readonly QuickPickItem<Choice>[]>;
  ran: string[];
  opened: { path: string; location?: unknown }[];
  revealed: unknown[];
  added: number;
}

function harness(options: {
  commands?: Command[];
  folders?: string[];
  files?: Record<string, string[]>;
  instance?: Partial<TabInstance> | null;
}): Harness {
  const state = {
    picks: [] as Pick[],
    ran: [] as string[],
    opened: [] as Harness['opened'],
    revealed: [] as unknown[],
    added: 0,
  };
  const resolvers: ((value: Choice | null) => void)[] = [];
  const instance =
    options.instance === null
      ? null
      : ({ reveal: (l: unknown) => state.revealed.push(l), ...options.instance } as TabInstance);
  const active: ActiveTab = { tabId: 't1', kindId: 'text', title: 'a', instance };
  const folders = options.folders ?? ['/work/app'];
  const services = unavailableWorkbenchServices({
    listCommands: () => options.commands ?? [],
    runCommand: (id) => {
      state.ran.push(id);
      return Promise.resolve();
    },
    openFile: (path, opts) => {
      state.opened.push({ path, ...(opts?.location ? { location: opts.location } : {}) });
      return Promise.resolve();
    },
    activeTab: () => active,
    translate: (key, values) => (values ? `${key}${JSON.stringify(values)}` : key),
    projects: {
      list: () => folders,
      add: () => {
        state.added++;
        return Promise.resolve(null);
      },
      remove: () => Promise.resolve(),
      onChange: () => () => undefined,
    },
    showQuickPick: <T>(pick: QuickPickOptions<T>) => {
      state.picks.push(pick as unknown as Pick);
      return new Promise<T | null>((resolve) =>
        resolvers.push(resolve as (v: Choice | null) => void),
      );
    },
  });
  (globalThis as unknown as { window: unknown }).window = {
    kentedesk: {
      invoke: (_channel: string, request: { root: string }) =>
        Promise.resolve({ files: options.files?.[request.root] ?? [], truncated: false }),
    },
  };
  const items = async (query: string) => {
    const pick = state.picks[state.picks.length - 1] as Pick;
    return await pick.items(query);
  };
  return {
    services,
    ...state,
    get added() {
      return state.added;
    },
    choose: async (query, index) => {
      const list = await items(query);
      resolvers.shift()?.((list[index] as QuickPickItem<Choice>).value);
    },
    items,
  } as Harness;
}

const command = (id: string, titleKey: string, extra: Partial<Command> = {}): Command => ({
  id,
  titleKey,
  run: () => undefined,
  ...extra,
});

beforeEach(() => {
  vi.stubGlobal('navigator', { platform: 'Win32' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as { window?: unknown }).window;
});

describe('command palette', () => {
  it('lists enabled commands with keybindings, ranked by the query', async () => {
    const h = harness({
      commands: [
        command('a.new', 'ns:newTab', { keybinding: 'CmdOrCtrl+T' }),
        command('a.hidden', 'ns:hiddenThing', { enabled: () => false }),
        command('a.close', 'ns:closeTab'),
      ],
    });
    void showCommandPalette(h.services);
    const all = await h.items('');
    expect(all.map((i) => i.label)).toEqual(['ns:closeTab', 'ns:newTab']);
    expect(all[1]?.detail).toBe('Ctrl+T');
    const ranked = await h.items('newt');
    expect(ranked.map((i) => i.label)).toEqual(['ns:newTab']);
  });

  it('runs the chosen command', async () => {
    const h = harness({ commands: [command('a.new', 'ns:newTab')] });
    const done = showCommandPalette(h.services);
    await h.choose('', 0);
    await done;
    expect(h.ran).toEqual(['a.new']);
  });
});

describe('go to anything', () => {
  const files = { '/work/app': ['src/Workbench.tsx', 'src/main.ts', 'README.md'] };

  it('ranks files by relative path with the folder name as detail', async () => {
    const h = harness({ files });
    void showGoToAnything(h.services);
    const items = await h.items('wbtsx');
    expect(items[0]?.label).toBe('src/Workbench.tsx');
    expect(items[0]?.detail).toBe('app');
  });

  it('opens a file at a line for name:line', async () => {
    const h = harness({ files });
    const done = showGoToAnything(h.services);
    await h.choose('main.ts:42:3', 0);
    await done;
    expect(h.opened).toEqual([
      { path: '/work/app/src/main.ts', location: { line: 42, column: 3 } },
    ]);
  });

  it('goes to a line in the active tab', async () => {
    const h = harness({ files });
    const done = showGoToAnything(h.services);
    const items = await h.items(':12');
    expect(items).toHaveLength(1);
    await h.choose(':12', 0);
    await done;
    expect(h.revealed).toEqual([{ line: 12 }]);
  });

  it('explains when the active tab cannot go to a line', async () => {
    const h = harness({ files, instance: null });
    void showGoToAnything(h.services);
    const items = await h.items(':12');
    expect(items[0]?.value).toEqual({ type: 'none' });
  });

  it('lists and reveals symbols of the active tab', async () => {
    const symbols = [
      { name: 'Introduction', level: 1, kind: 'heading', location: { line: 1 } },
      { name: 'Usage', level: 1, kind: 'heading', location: { line: 20 } },
    ] as const;
    const h = harness({ files, instance: { getSymbols: () => symbols } });
    const done = showGoToAnything(h.services, '@');
    expect(h.picks[0]?.initialQuery).toBe('@');
    expect((await h.items('@')).map((i) => i.label)).toEqual(['Introduction', 'Usage']);
    await h.choose('@us', 0);
    await done;
    expect(h.revealed).toEqual([{ line: 20 }]);
  });

  it('switches to commands with a > prefix', async () => {
    const h = harness({ files, commands: [command('a.new', 'ns:newTab')] });
    const done = showGoToAnything(h.services);
    await h.choose('>new', 0);
    await done;
    expect(h.ran).toEqual(['a.new']);
  });

  it('offers to add a folder when none is open', async () => {
    const h = harness({ folders: [] });
    const done = showGoToAnything(h.services);
    const items = await h.items('x');
    expect(items).toHaveLength(1);
    await h.choose('x', 0);
    await done;
    expect(h.services.projects.list()).toEqual([]);
    expect(h.added).toBe(1);
  });
});
