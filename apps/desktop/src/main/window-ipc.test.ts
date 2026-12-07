import { describe, expect, it } from 'vitest';
import type { SerializedTab } from '@kentedesk/contracts';
import { registerWindowIpc } from './window-ipc';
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
});
