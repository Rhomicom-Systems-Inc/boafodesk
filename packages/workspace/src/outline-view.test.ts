// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type ActiveTab,
  type DocumentSymbol,
  type TabInstance,
} from '@boafodesk/contracts';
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

  it('renders symbol kind icons, tracks aria-selected, and resets focus on tab switch', () => {
    const allKinds: DocumentSymbol[] = [
      { name: 'Heading', level: 1, kind: 'heading', location: { line: 1 } },
      { name: 'fn', level: 1, kind: 'function', location: { line: 2 } },
      { name: 'Cls', level: 1, kind: 'class', location: { line: 3 } },
      { name: 'val', level: 1, kind: 'variable', location: { line: 4 } },
      { name: 'other', level: 1, kind: 'other', location: { line: 5 } },
    ];
    const { host, setActive } = setup({ getSymbols: () => allKinds });
    const items = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(['Heading', 'fn', 'Cls', 'val', 'other']);
    for (const item of items) {
      const icon = item.querySelector('svg.kd-outline-icon');
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute('aria-hidden')).toBe('true');
    }
    expect(items.map((item) => item.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
    ]);

    const tree = host.querySelector<HTMLElement>('[role="tree"]')!;
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(items[1]?.getAttribute('aria-selected')).toBe('true');
    expect(items[0]?.getAttribute('aria-selected')).toBe('false');

    setActive({
      tabId: 'tab-2',
      kindId: 'markdown',
      title: 'Other',
      instance: { serialize: () => ({}), dispose: () => {}, getSymbols: () => allKinds },
    });
    const nextItems = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(nextItems[0]?.getAttribute('aria-selected')).toBe('true');
    expect(nextItems[0]?.tabIndex).toBe(0);
  });

  it('moves to first direct child on ArrowRight and supports 600ms type-ahead', () => {
    const typedSymbols: DocumentSymbol[] = [
      { name: 'Intro', level: 1, kind: 'heading', location: { line: 1 } },
      { name: 'Details', level: 2, kind: 'heading', location: { line: 2 } },
      { name: 'my symbol', level: 1, kind: 'function', location: { line: 3 } },
      { name: 'my other', level: 1, kind: 'variable', location: { line: 4 } },
    ];
    const reveal = vi.fn();
    const { host } = setup({ getSymbols: () => typedSymbols, reveal });
    const tree = host.querySelector<HTMLElement>('[role="tree"]')!;

    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Details');
    // ArrowRight on a leaf stays put.
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Details');

    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('my symbol');
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', bubbles: true }));
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(reveal).not.toHaveBeenCalled();
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('my other');

    now.mockReturnValue(11_000);
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(reveal).toHaveBeenCalledWith({ line: 4 });
    now.mockRestore();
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
