import {
  unavailableWorkbenchServices,
  type BoafodeskApi,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type TabContext,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import { treeStrings } from '../tree/strings';
import { mediaStrings } from './strings';

type Handler = (request: unknown) => unknown;

export interface FakeApi {
  readonly api: BoafodeskApi;
  readonly calls: { channel: string; request: unknown }[];
  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void;
}

/** A BoafodeskApi that answers from `handlers` and records every call. */
export function createFakeApi(handlers: Record<string, Handler> = {}): FakeApi {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const calls: FakeApi['calls'] = [];
  const defaults: Record<string, Handler> = {
    'file:watch': () => undefined,
    'file:unwatch': () => undefined,
  };
  const api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      calls.push({ channel, request });
      const handler = handlers[channel] ?? defaults[channel];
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
  return {
    api,
    calls,
    emit: (channel, payload) => listeners.get(channel)?.forEach((listener) => listener(payload)),
  };
}

export interface FakeContext {
  readonly context: TabContext;
  readonly titles: string[];
  readonly statuses: Map<string, string | null>;
  readonly stateChanges: { count: number };
  readonly symbolsChanges: { count: number };
}

/** A tab context whose translator resolves the viewers strings, as the app's does. */
export function createFakeContext(services: Partial<WorkbenchServices> = {}): FakeContext {
  const titles: string[] = [];
  const statuses = new Map<string, string | null>();
  const stateChanges = { count: 0 };
  const symbolsChanges = { count: 0 };
  const context: TabContext = {
    tabId: 'tab-1',
    setTitle: (title) => titles.push(title),
    setDirty: () => undefined,
    symbolsChanged: () => {
      symbolsChanges.count += 1;
    },
    stateChanged: () => {
      stateChanges.count += 1;
    },
    services: unavailableWorkbenchServices({
      activeTab: () => ({ tabId: 'tab-1', kindId: 'test', title: 'test', instance: null }),
      onActiveTabChange: () => () => undefined,
      setStatusItem: (id, text) => {
        statuses.set(id, text);
      },
      ...services,
    }),
    t: (key, values) => {
      const name = key.startsWith('viewers:') ? key.slice('viewers:'.length) : null;
      const template = name === null ? undefined : (mediaStrings[name] ?? treeStrings[name]);
      if (typeof template !== 'string') return `missing:${key}`;
      return template.replace(/\{\{(\w+)\}\}/g, (_match, token: string) =>
        String(values?.[token] ?? ''),
      );
    },
  };
  return { context, titles, statuses, stateChanges, symbolsChanges };
}
