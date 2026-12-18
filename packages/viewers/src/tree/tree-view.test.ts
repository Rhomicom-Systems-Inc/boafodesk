// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { parseJson } from './json-parse';
import { CHILD_PAGE, TreeView } from './tree-view';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const t = (key: string, values?: Record<string, unknown>): string =>
  `${key}${values ? JSON.stringify(values) : ''}`;

function view(json: string) {
  const model = parseJson(enc(json), { allowComments: false, maxNodes: 100_000 }).model!;
  const selected: number[] = [];
  const activated: number[] = [];
  const tree = new TreeView(
    model,
    t,
    {
      onSelect: (node: number) => selected.push(node),
      onActivate: (node: number) => activated.push(node),
      onExpandChange: () => undefined,
    },
    'Nodes',
  );
  document.body.append(tree.element);
  return { model, tree, selected, activated };
}

const key = (tree: TreeView, name: string): void => {
  tree.element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
};

describe('TreeView', () => {
  it('has the tree role and tree items with levels', () => {
    const { tree } = view('{"a":{"b":1}}');
    tree.openFirstLevel();
    expect(tree.element.getAttribute('role')).toBe('tree');
    const items = Array.from(tree.element.querySelectorAll('[role="treeitem"]'));
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.getAttribute('aria-level')).toBe('1');
    expect(items.every((item) => item.hasAttribute('aria-selected'))).toBe(true);
  });

  it('moves with arrow keys, expands with Right and collapses with Left', () => {
    const { tree } = view('{"a":{"b":1},"c":2}');
    key(tree, 'Home');
    const first = tree.selectedNode;
    expect(first).toBeGreaterThan(0);
    const before = tree.rowCount;
    key(tree, 'ArrowRight');
    expect(tree.rowCount).toBeGreaterThan(before);
    key(tree, 'ArrowLeft');
    expect(tree.rowCount).toBe(before);
    key(tree, 'ArrowRight');
    key(tree, 'ArrowDown');
    expect(tree.selectedNode).not.toBe(first);
  });

  it('reports Enter as go to source', () => {
    const { tree, activated } = view('{"a":1}');
    key(tree, 'Home');
    key(tree, 'Enter');
    expect(activated.length).toBe(1);
  });

  it('finds by name and by value, ignoring case, and steps through matches', () => {
    const { tree } = view('{"Alpha":"beta","list":[{"k":"ALPHA"}]}');
    const state = tree.find('alpha');
    expect(state.total).toBe(2);
    expect(tree.findStep(1).current).toBe(1);
    expect(tree.findStep(1).current).toBe(2);
    expect(tree.findStep(1).current).toBe(1);
  });

  it('pages a long list of children and keeps the row count bounded', () => {
    const items = Array.from({ length: CHILD_PAGE * 2 + 5 }, (_, i) => i).join(',');
    const { tree } = view(`[${items}]`);
    tree.openFirstLevel();
    expect(tree.rowCount).toBeLessThanOrEqual(1 + CHILD_PAGE + 1);
    expect(tree.element.querySelectorAll('[role="treeitem"]').length).toBeLessThan(100);
  });

  it('restores open nodes and selection', () => {
    const { tree, model } = view('{"a":{"b":{"c":1}}}');
    const ids = [1, 2, 3];
    tree.restore(ids, 4, 0);
    expect(tree.selectedNode).toBe(4);
    expect(model.count).toBe(5);
    expect(tree.expandedNodes().sort()).toEqual(ids);
  });

  it('selects row 0 in openFirstLevel without focusing and selects clicked rows from targets', () => {
    const { tree } = view('{"a":{"b":1},"c":2}');
    const focusSpy = vi.spyOn(tree.element, 'focus');
    tree.openFirstLevel();
    expect(tree.selectedNode).toBe(1);
    expect(focusSpy).not.toHaveBeenCalled();

    const rows = tree.element.querySelectorAll('.kd-tree-row');
    expect(rows.length).toBeGreaterThan(1);
    const picked = tree.selectRowFromTarget(rows[1]!.firstElementChild);
    expect(picked).toBeGreaterThan(1);
    expect(tree.selectedNode).toBe(picked);
  });
});
