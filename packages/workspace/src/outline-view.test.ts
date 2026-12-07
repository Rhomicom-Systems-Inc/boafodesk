// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ActiveTab,
  type DocumentSymbol,
  type TabInstance,
} from '@kentedesk/contracts';
import { OutlineView, outlineTree } from './outline-view';

const symbols: DocumentSymbol[] = [
  { name: 'Intro', level: 2, kind: 'heading', location: { line: 1 } },
  { name: 'Details', level: 3, kind: 'heading', location: { line: 5 } },
  { name: 'End', level: 2, kind: 'heading', location: { line: 9 } },
];

function setup(instance: Partial<TabInstance> | null) {
  const host = document.createElement('div');
  document.body.append(host);
  let active: ActiveTab | null = instance
    ? {
        tabId: 'tab-1',
        kindId: 'markdown',
        title: 'Notes',
        instance: { serialize: () => ({}), dispose: () => {}, ...instance },
      }
    : null;
  const activeListeners = new Set<(tab: ActiveTab | null) => void>();
  const symbolListeners = new Set<(tabId: string) => void>();
  const focusTab = vi.fn();
  const services = {
    ...unavailableWorkbenchServices(),
    activeTab: () => active,
    focusTab,
    onActiveTabChange: (listener: (tab: ActiveTab | null) => void) => {
      activeListeners.add(listener);
      return () => activeListeners.delete(listener);
    },
  };
  const view = new OutlineView(
    host,
    services,
    (key) => key,
    (listener) => {
      symbolListeners.add(listener);
      return () => symbolListeners.delete(listener);
    },
  );
  return {
    host,
    view,
    focusTab,
    setActive(tab: ActiveTab | null) {
      active = tab;
      for (const listener of activeListeners) listener(tab);
    },
    symbolsChanged(tabId: string) {
      for (const listener of symbolListeners) listener(tabId);
    },
    listenerCount: () => activeListeners.size + symbolListeners.size,
  };
}

describe('OutlineView', () => {
  it('shows the symbols as a tree, nested by level', () => {
    const { host } = setup({ getSymbols: () => symbols });
    const tree = host.querySelector('[role="tree"]');
    expect(tree?.getAttribute('aria-label')).toBe('outlineTree');
    const items = [...host.querySelectorAll('[role="treeitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(['Intro', 'Details', 'End']);
    expect(items.map((item) => item.getAttribute('aria-level'))).toEqual(['1', '2', '1']);
    expect(items.map((item) => (item as HTMLElement).tabIndex)).toEqual([0, -1, -1]);
    expect(items.map((item) => item.getAttribute('aria-posinset'))).toEqual(['1', '1', '2']);
    expect(items.map((item) => item.getAttribute('aria-setsize'))).toEqual(['2', '1', '2']);
  });

  it('moves to the parent with ArrowLeft', () => {
    const { host } = setup({ getSymbols: () => symbols });
    const tree = host.querySelector<HTMLElement>('[role="tree"]')!;
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Details');
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Intro');
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Intro');
  });

  it('explains why it is empty', () => {
    expect(setup(null).host.textContent).toContain('outlineNoTab');
    expect(setup({}).host.textContent).toContain('outlineUnsupported');
    expect(setup({ getSymbols: () => [] }).host.textContent).toContain('outlineEmpty');
  });

  it('moves with the arrow keys and reveals on Enter', () => {
    const reveal = vi.fn();
    const { host, focusTab } = setup({ getSymbols: () => symbols, reveal });
    const tree = host.querySelector<HTMLElement>('[role="tree"]')!;
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Details');
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(focusTab).toHaveBeenCalledWith('tab-1');
    expect(reveal).toHaveBeenCalledWith({ line: 5 });
  });

  it('reveals the clicked symbol', () => {
    const reveal = vi.fn();
    const { host } = setup({ getSymbols: () => symbols, reveal });
    host.querySelectorAll<HTMLElement>('[role="treeitem"]')[2]!.click();
    expect(reveal).toHaveBeenCalledWith({ line: 9 });
  });

  it('refreshes when the active tab changes its symbols', () => {
    let current = symbols.slice(0, 1);
    const { host, symbolsChanged } = setup({ getSymbols: () => current });
    current = symbols;
    symbolsChanged('other-tab');
    expect(host.querySelectorAll('[role="treeitem"]')).toHaveLength(1);
    symbolsChanged('tab-1');
    expect(host.querySelectorAll('[role="treeitem"]')).toHaveLength(3);
  });

  it('follows the active tab and unsubscribes on dispose', () => {
    const { host, view, setActive, listenerCount } = setup({ getSymbols: () => symbols });
    setActive(null);
    expect(host.querySelectorAll('[role="treeitem"]')).toHaveLength(0);
    view.dispose();
    expect(listenerCount()).toBe(0);
    expect(host.childElementCount).toBe(0);
  });
});

describe('outlineTree', () => {
  it('nests by the nearest lower level and counts siblings', () => {
    expect(outlineTree([1, 3, 2, 2, 1, 4])).toEqual([
      { level: 1, parent: -1, posInSet: 1, setSize: 2 },
      { level: 2, parent: 0, posInSet: 1, setSize: 3 },
      { level: 2, parent: 0, posInSet: 2, setSize: 3 },
      { level: 2, parent: 0, posInSet: 3, setSize: 3 },
      { level: 1, parent: -1, posInSet: 2, setSize: 2 },
      { level: 2, parent: 4, posInSet: 1, setSize: 1 },
    ]);
  });
});
