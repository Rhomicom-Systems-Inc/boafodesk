import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SerializedTab } from '@boafodesk/contracts';
import { MERGE_TIMEOUT_MS, registerWindowIpc } from './window-ipc';
import { FakeRegistry, FakeWindows, textTab, type FakeWindow } from './window-test-fakes';

function setup() {
  const registry = new FakeRegistry();
  const windows = new FakeWindows();
  const ipc = registerWindowIpc(registry.asRegistry(), windows.asManager());
  const orphans: SerializedTab[][] = [];
  ipc.onOrphaned((tabs) => orphans.push(tabs));
  const open = (): FakeWindow => {
    const win = windows.create() as unknown as FakeWindow;
    registry.invoke('window:ready', win.id);
    return win;
  };
  return { registry, windows, ipc, orphans, open };
}

const transfer = (registry: FakeRegistry, from: number, tab: SerializedTab, to?: number) =>
  registry.invoke('tab:transfer', from, {
    tab,
    ...(to === undefined ? {} : { targetWindowId: to }),
  }) as { windowId: number };

describe('registerWindowIpc', () => {
  it('queues tabs until the window is ready, and takeQueued hands them over', () => {
    const { registry, ipc, open } = setup();
    const source = open();
    const { windowId } = transfer(registry, source.id, textTab('a', 'buf-a'));
    expect(registry.sentTo(windowId, 'tab:adopt')).toHaveLength(0);
    expect(ipc.takeQueued()).toEqual([{ windowId, tabs: [textTab('a', 'buf-a')] }]);
    expect(ipc.takeQueued()).toEqual([]);
  });

  it('sends a queued tab to another open window when its source is gone', () => {
    const { registry, windows, orphans, open } = setup();
    const source = open();
    const other = open();
    const { windowId } = transfer(registry, source.id, textTab('a', 'buf-a'));
    source.close();
    (windows.get(windowId) as unknown as FakeWindow).close();
    expect(registry.sentTo(other.id, 'tab:adopt')).toEqual([{ tab: textTab('a', 'buf-a') }]);
    expect(orphans).toEqual([]);
  });

  it('hands on queued tabs when no window is left to take them', () => {
    const { registry, windows, orphans, open } = setup();
    const source = open();
    const { windowId } = transfer(registry, source.id, textTab('a', 'buf-a'));
    source.close();
    (windows.get(windowId) as unknown as FakeWindow).close();
    expect(orphans).toEqual([[textTab('a', 'buf-a')]]);
  });

  it('tells listeners each time a window is ready', () => {
    const { ipc, open } = setup();
    const readyIds: number[] = [];
    ipc.onReady((windowId) => readyIds.push(windowId));
    const win = open();
    expect(readyIds).toEqual([win.id]);
    expect(ipc.isReady(win.id)).toBe(true);
  });

  describe('mergeAll', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('asks every other window to merge and counts those that closed', async () => {
      const { registry, windows, open } = setup();
      const target = open();
      const a = open();
      const b = open();
      registry.onSend = (windowId, channel) => {
        if (channel === 'window:mergeInto') {
          queueMicrotask(() => (windows.get(windowId) as unknown as FakeWindow).close());
        }
      };
      const result = await registry.invoke('window:mergeAll', target.id);
      expect(result).toEqual({ windows: 2, failed: 0 });
      expect(registry.sentTo(a.id, 'window:mergeInto')).toEqual([{ targetWindowId: target.id }]);
      expect(registry.sentTo(b.id, 'window:mergeInto')).toEqual([{ targetWindowId: target.id }]);
      expect(registry.sentTo(target.id, 'window:mergeInto')).toEqual([]);
      expect(windows.all().map((win) => win.id)).toEqual([target.id]);
    });

    it('waits for a window that is not ready before asking it', async () => {
      const { registry, windows, open } = setup();
      const target = open();
      const late = windows.create() as unknown as FakeWindow;
      const merged = registry.invoke('window:mergeAll', target.id) as Promise<unknown>;
      expect(registry.sentTo(late.id, 'window:mergeInto')).toEqual([]);
      registry.invoke('window:ready', late.id);
      expect(registry.sentTo(late.id, 'window:mergeInto')).toEqual([{ targetWindowId: target.id }]);
      late.close();
      await expect(merged).resolves.toEqual({ windows: 1, failed: 0 });
    });

    it('reports windows that do not close in time as failed', async () => {
      vi.useFakeTimers();
      const { registry, open } = setup();
      const target = open();
      const stuck = open();
      const merged = registry.invoke('window:mergeAll', target.id) as Promise<unknown>;
      await vi.advanceTimersByTimeAsync(MERGE_TIMEOUT_MS);
      await expect(merged).resolves.toEqual({ windows: 0, failed: 1 });
      expect(stuck.isDestroyed()).toBe(false);
    });

    it('sends the outcome of a menu merge to the target window', async () => {
      const { registry, windows, open, ipc } = setup();
      const target = open();
      open();
      registry.onSend = (windowId, channel) => {
        if (channel === 'window:mergeInto') {
          queueMicrotask(() => (windows.get(windowId) as unknown as FakeWindow).close());
        }
      };
      await ipc.mergeAllAndReport(target.id);
      expect(registry.sentTo(target.id, 'window:mergeDone')).toEqual([{ windows: 1, failed: 0 }]);
    });

    it('resolves at once when there is no other window', async () => {
      const { registry, open } = setup();
      const target = open();
      await expect(registry.invoke('window:mergeAll', target.id)).resolves.toEqual({
        windows: 0,
        failed: 0,
      });
    });
  });
});
