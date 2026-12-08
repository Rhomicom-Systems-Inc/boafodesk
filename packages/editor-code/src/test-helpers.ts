import {
  unavailableWorkbenchServices,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type BoafodeskApi,
  type TabContext,
  type WorkbenchServices,
} from '@boafodesk/contracts';

type Handler = (request: unknown) => unknown;

export interface FakeApi {
  api: BoafodeskApi;
  calls: { channel: string; request: unknown }[];
  handlers: Map<string, Handler>;
  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void;
}

/** A BoafodeskApi that answers from `handlers` and records every call. Installed as window.boafodesk. */
export function installFakeApi(handlers: Record<string, Handler> = {}): FakeApi {
  const map = new Map<string, Handler>(Object.entries(handlers));
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const calls: FakeApi['calls'] = [];
  const defaults: Record<string, Handler> = {
    'buffer:get': () => null,
    'buffer:set': () => undefined,
    'buffer:delete': () => undefined,
    'file:watch': () => undefined,
    'file:unwatch': () => undefined,
  };
  const api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      calls.push({ channel, request });
      const handler = map.get(channel) ?? defaults[channel];
      if (!handler) return Promise.reject(new Error(`No handler for ${channel}`));
      try {
        return Promise.resolve(handler(request));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    on: (channel: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
      return () => set.delete(listener);
    },
    windowId: 1,
    platform: 'linux',
  } as unknown as BoafodeskApi;
  (window as unknown as { boafodesk: BoafodeskApi }).boafodesk = api;
  return {
    api,
    calls,
    handlers: map,
    emit: (channel, payload) => listeners.get(channel)?.forEach((listener) => listener(payload)),
  };
}

export interface FakeContext {
  context: TabContext;
  titles: string[];
  dirty: boolean[];
  statuses: (string | null)[];
  stateChanges: { count: number };
  symbolsChanges: { count: number };
}

export const STRINGS: Record<string, string> = {
  changedOnDisk: 'This file changed on disk.',
  deletedFromDisk: 'This file was deleted from disk.',
  reload: 'Reload',
  keepMine: 'Keep my version',
  keep: 'Keep',
  closeTab: 'Close tab',
  overwrite: 'Overwrite',
  cancel: 'Cancel',
};

export function fakeContext(services: Partial<WorkbenchServices> = {}): FakeContext {
  const titles: string[] = [];
  const dirty: boolean[] = [];
  const statuses: (string | null)[] = [];
  const stateChanges = { count: 0 };
  const symbolsChanges = { count: 0 };
  const context: TabContext = {
    tabId: 'tab-1',
    setTitle: (title) => titles.push(title),
    setDirty: (value) => dirty.push(value),
    symbolsChanged: () => {
      symbolsChanges.count += 1;
    },
    stateChanged: () => {
      stateChanges.count += 1;
    },
    services: unavailableWorkbenchServices({
      showStatus: (message) => statuses.push(message),
      ...services,
    }),
    // Like the app's translator, only keys in the editor-code namespace resolve.
    t: (key, values) => {
      const prefix = 'editor-code:';
      const text = key.startsWith(prefix)
        ? (STRINGS[key.slice(prefix.length)] ?? key.slice(prefix.length))
        : `missing:${key}`;
      return text + (values ? ` ${JSON.stringify(values)}` : '');
    },
  };
  return { context, titles, dirty, statuses, stateChanges, symbolsChanges };
}

export function fileResponse(text: string, mtimeMs = 1000): unknown {
  return { text, encoding: 'utf-8', bom: false, eol: 'lf', mtimeMs, size: text.length };
}
