import type { Translate } from '../media/dom';
import { FLAG_REPEATED_KEY, NodeKind, nameOf, valueOf, type TreeModel } from './tree-model';

/** Height of every row, in pixels. Rows have one line, so the list can place them by index. */
export const ROW_HEIGHT = 22;
/** Children shown under a node at first, and added by each "Show more". */
export const CHILD_PAGE = 500;
/** Most rows the list holds, so its height stays below what the browser can draw. */
export const MAX_ROWS = 1_000_000;
/** Expand all stops adding rows past this many. Show more still reaches the rest. */
export const EXPAND_ALL_ROWS = 200_000;
/** Most matches find keeps. */
export const MAX_MATCHES = 50_000;
const OVERSCAN = 8;
const PREVIEW_CHARS = 200;

/** A row is a node id, or, for the "Show more" row under a parent, -(parent + 1). */
export const moreRowFor = (parent: number): number => -(parent + 1);
export const isMoreRow = (row: number): boolean => row < 0;
export const moreRowParent = (row: number): number => -row - 1;

export interface TreeViewHooks {
  /** The selected node changed, or nothing is selected (-1). */
  onSelect(node: number): void;
  /** Enter on a node: show it in the source. */
  onActivate(node: number): void;
  /** Rows were expanded or collapsed. The tab saves its state. */
  onExpandChange(): void;
}

export interface FindState {
  readonly total: number;
  /** 1-based, 0 when the selection is not on a match. */
  readonly current: number;
  /** True when more nodes match than find keeps. */
  readonly capped: boolean;
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ');
  return oneLine.length > PREVIEW_CHARS ? `${oneLine.slice(0, PREVIEW_CHARS)}...` : oneLine;
}

function span(className: string, text: string): HTMLSpanElement {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

let nextViewId = 0;

/**
 * A tree of rows drawn from a model, with only the rows in view in the page.
 * It owns which nodes are open, the selection, find and the keyboard. It never
 * changes the model, and it reads the model's flat arrays directly.
 */
export class TreeView {
  readonly element: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly expanded = new Set<number>();
  /** How many children are shown under a node that has more than a page. */
  private readonly shown = new Map<number, number>();
  private rows: Int32Array = new Int32Array(0);
  private depths: Uint32Array = new Uint32Array(0);
  private selectedRow = 0;
  private hasSelection = false;
  private matches: Int32Array = new Int32Array(0);
  private matchSet = new Set<number>();
  private matchesCapped = false;
  private readonly idPrefix = `kd-tree-${++nextViewId}`;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    private readonly model: TreeModel,
    private readonly t: Translate,
    private readonly hooks: TreeViewHooks,
    label: string,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'kd-tree-scroller';
    this.element.setAttribute('role', 'tree');
    this.element.setAttribute('aria-label', label);
    this.element.tabIndex = 0;
    this.spacer = document.createElement('div');
    this.spacer.className = 'kd-tree-spacer';
    this.element.append(this.spacer);
    this.element.addEventListener('scroll', () => this.render());
    this.element.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.element.addEventListener('click', (event) => this.onClick(event));
    this.element.addEventListener('dblclick', (event) => this.onDoubleClick(event));
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.render());
      this.resizeObserver.observe(this.element);
    }
    this.rebuildRows();
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.element.remove();
  }

  // ---- State the tab saves and restores ----

  /** Ids of the open nodes. */
  expandedNodes(): number[] {
    return [...this.expanded];
  }

  /** The selected node, or -1 when nothing is selected or the "Show more" row is. */
  get selectedNode(): number {
    if (!this.hasSelection) return -1;
    const row = this.rows[this.selectedRow];
    return row === undefined || isMoreRow(row) ? -1 : row;
  }

  get rowCount(): number {
    return this.rows.length;
  }

  get scrollTop(): number {
    return this.element.scrollTop;
  }

  /** Opens `nodes`, selects `selected` (showing it) and scrolls. Used for a restored or reloaded tab. */
  restore(nodes: Iterable<number>, selected: number, scrollTop: number): void {
    this.expanded.clear();
    for (const node of nodes) if (this.model.childCount[node]! > 0) this.expanded.add(node);
    this.rebuildRows();
    if (selected >= 0) this.selectNode(selected, false);
    this.element.scrollTop = scrollTop;
    this.render();
  }

  /** The first top-level container is opened, so a new tab shows something. */
  openFirstLevel(): void {
    for (let node = this.model.firstChild[0]!; node >= 0; node = this.model.nextSibling[node]!) {
      if (this.model.childCount[node]! > 0) {
        this.expanded.add(node);
        break;
      }
    }
    this.rebuildRows();
    if (this.rows.length > 0 && !this.hasSelection) this.select(0, false);
  }

  /** Selects the tree row enclosing `target` if it is a real node row, returning its node id or -1. */
  selectRowFromTarget(target: EventTarget | null): number {
    const rowElement =
      target instanceof Element ? target.closest<HTMLElement>('.kd-tree-row') : null;
    const index = rowElement ? Number(rowElement.dataset.row) : -1;
    if (!Number.isInteger(index) || index < 0 || index >= this.rows.length) return -1;
    const entry = this.rows[index]!;
    if (isMoreRow(entry)) return -1;
    this.select(index);
    return entry;
  }

  // ---- Rows ----

  private rebuildRows(): void {
    const { model } = this;
    const rows: number[] = [];
    const depths: number[] = [];
    interface Frame {
      next: number;
      left: number;
      readonly depth: number;
      readonly parent: number;
    }
    const frames: Frame[] = [
      { next: model.firstChild[0]!, left: Number.POSITIVE_INFINITY, depth: 0, parent: 0 },
    ];
    while (frames.length > 0 && rows.length < MAX_ROWS) {
      const frame = frames[frames.length - 1]!;
      if (frame.next < 0) {
        frames.pop();
        continue;
      }
      if (frame.left === 0) {
        rows.push(moreRowFor(frame.parent));
        depths.push(frame.depth);
        frames.pop();
        continue;
      }
      const child = frame.next;
      frame.next = model.nextSibling[child]!;
      frame.left -= 1;
      rows.push(child);
      depths.push(frame.depth);
      if (this.expanded.has(child) && model.childCount[child]! > 0) {
        frames.push({
          next: model.firstChild[child]!,
          left: this.shown.get(child) ?? CHILD_PAGE,
          depth: frame.depth + 1,
          parent: child,
        });
      }
    }
    // Keep the selection on the same node when rows move.
    const selected = this.hasSelection ? this.rows[this.selectedRow] : undefined;
    this.rows = Int32Array.from(rows);
    this.depths = Uint32Array.from(depths);
    if (selected !== undefined) {
      const at = this.rows.indexOf(selected);
      if (at >= 0) this.selectedRow = at;
      else this.hasSelection = false;
    }
    this.spacer.style.height = `${this.rows.length * ROW_HEIGHT}px`;
    this.render();
  }

  private render(): void {
    const height = this.element.clientHeight || 400;
    const first = Math.max(0, Math.floor(this.element.scrollTop / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(
      this.rows.length - 1,
      Math.ceil((this.element.scrollTop + height) / ROW_HEIGHT) + OVERSCAN,
    );
    const nodes: HTMLElement[] = [];
    let activeId: string | null = null;
    for (let i = first; i <= last; i += 1) {
      const row = this.buildRow(i);
      if (this.hasSelection && i === this.selectedRow) activeId = row.id;
      nodes.push(row);
    }
    this.spacer.replaceChildren(...nodes);
    if (activeId === null) this.element.removeAttribute('aria-activedescendant');
    else this.element.setAttribute('aria-activedescendant', activeId);
  }

  private buildRow(index: number): HTMLElement {
    const { model } = this;
    const row = this.rows[index]!;
    const depth = this.depths[index]!;
    const element = document.createElement('div');
    element.className = 'kd-tree-row';
    element.id = `${this.idPrefix}-${row}`;
    element.dataset.row = String(index);
    element.setAttribute('role', 'treeitem');
    element.setAttribute('aria-level', String(depth + 1));
    element.style.top = `${index * ROW_HEIGHT}px`;
    element.style.paddingInlineStart = `${depth * 16 + 4}px`;
    const selected = this.hasSelection && index === this.selectedRow;
    element.setAttribute('aria-selected', String(selected));
    if (selected) element.classList.add('kd-tree-selected');
    const twisty = document.createElement('span');
    twisty.className = 'kd-tree-twisty';
    twisty.setAttribute('aria-hidden', 'true');
    element.append(twisty);
    if (isMoreRow(row)) {
      const parent = moreRowParent(row);
      const left = model.childCount[parent]! - (this.shown.get(parent) ?? CHILD_PAGE);
      element.classList.add('kd-tree-more');
      element.append(span('kd-tree-label', this.t('viewers:tree.showMore', { count: left })));
      return element;
    }
    if (model.childCount[row]! > 0) {
      const open = this.expanded.has(row);
      element.setAttribute('aria-expanded', String(open));
      twisty.classList.add(open ? 'kd-tree-twisty-open' : 'kd-tree-twisty-closed');
    }
    if (this.matchSet.has(row)) element.classList.add('kd-tree-match');
    const label = document.createElement('span');
    label.className = 'kd-tree-label';
    this.fillLabel(label, row, element);
    element.append(label);
    return element;
  }

  private fillLabel(label: HTMLElement, node: number, element: HTMLElement): void {
    const { model } = this;
    const name = nameOf(model, node);
    const value = valueOf(model, node);
    const count = model.childCount[node]!;
    const kind = model.kind[node]!;
    const parts: Node[] = [];
    switch (kind) {
      case NodeKind.Element:
        parts.push(span('kd-tree-tag', name));
        if (value) parts.push(span('kd-tree-muted', ` ${value}`));
        if (count > 0) parts.push(span('kd-tree-muted', ` (${count})`));
        break;
      case NodeKind.Attribute:
        parts.push(span('kd-tree-prop', `@${name}`), span('kd-tree-muted', ' = '));
        parts.push(span('kd-tree-string', `"${clip(value)}"`));
        break;
      case NodeKind.Text:
        parts.push(span('kd-tree-string', clip(value)));
        break;
      case NodeKind.CData:
        parts.push(span('kd-tree-muted', 'CDATA '), span('kd-tree-string', clip(value)));
        break;
      case NodeKind.Comment:
        parts.push(span('kd-tree-comment', `<!-- ${clip(value)} -->`));
        break;
      case NodeKind.Instruction:
        parts.push(
          span('kd-tree-keyword', `<?${name}`),
          span('kd-tree-muted', ` ${clip(value)}?>`),
        );
        break;
      case NodeKind.Doctype:
        parts.push(span('kd-tree-keyword', `<!DOCTYPE ${name}`));
        parts.push(span('kd-tree-muted', value ? ` ${clip(value)}>` : '>'));
        break;
      default: {
        const inArray = model.kind[model.parent[node]!] === NodeKind.Array;
        const key = inArray ? `[${model.index[node]}]` : name;
        if (model.parent[node] !== 0)
          parts.push(span('kd-tree-prop', key), span('kd-tree-muted', ': '));
        if (kind === NodeKind.Object) parts.push(span('kd-tree-muted', `{${count}}`));
        else if (kind === NodeKind.Array) parts.push(span('kd-tree-muted', `[${count}]`));
        else if (kind === NodeKind.String) parts.push(span('kd-tree-string', `"${clip(value)}"`));
        else if (kind === NodeKind.Number) parts.push(span('kd-tree-number', value));
        else parts.push(span('kd-tree-keyword', value));
        if (model.flags[node]! & FLAG_REPEATED_KEY) {
          parts.push(span('kd-tree-badge', this.t('viewers:tree.repeatedKey')));
        }
      }
    }
    label.append(...parts);
    if (value.length > PREVIEW_CHARS) element.title = value.slice(0, 2000);
  }

  // ---- Selection and opening ----

  private select(index: number, notify = true): void {
    if (this.rows.length === 0) return;
    this.selectedRow = Math.min(Math.max(index, 0), this.rows.length - 1);
    this.hasSelection = true;
    this.scrollRowIntoView(this.selectedRow);
    this.render();
    if (notify) this.hooks.onSelect(this.selectedNode);
  }

  private scrollRowIntoView(index: number): void {
    const height = this.element.clientHeight || 400;
    const top = index * ROW_HEIGHT;
    if (top < this.element.scrollTop) this.element.scrollTop = top;
    else if (top + ROW_HEIGHT > this.element.scrollTop + height) {
      this.element.scrollTop = top + ROW_HEIGHT - height;
    }
  }

  /** Opens every parent of `node` (and widens their pages) so its row exists. */
  private reveal(node: number): void {
    const { model } = this;
    for (let at = node; model.parent[at]! > 0;) {
      const parent = model.parent[at]!;
      this.expanded.add(parent);
      const needed = model.index[at]! + 1;
      if (needed > (this.shown.get(parent) ?? CHILD_PAGE)) {
        this.shown.set(parent, Math.ceil(needed / CHILD_PAGE) * CHILD_PAGE);
      }
      at = parent;
    }
  }

  /** Selects a node and shows its row, opening what is above it. */
  selectNode(node: number, notify = true): void {
    if (node <= 0 || node >= this.model.count) return;
    this.reveal(node);
    this.rebuildRows();
    const at = this.rows.indexOf(node);
    if (at >= 0) this.select(at, notify);
  }

  private toggleRow(index: number): void {
    const row = this.rows[index];
    if (row === undefined) return;
    if (isMoreRow(row)) {
      const parent = moreRowParent(row);
      this.shown.set(parent, (this.shown.get(parent) ?? CHILD_PAGE) + CHILD_PAGE);
      this.rebuildRows();
      return;
    }
    if (this.model.childCount[row]! === 0) return;
    if (this.expanded.has(row)) this.expanded.delete(row);
    else this.expanded.add(row);
    this.rebuildRows();
    this.hooks.onExpandChange();
  }

  expandAll(): void {
    const { model } = this;
    let budget = EXPAND_ALL_ROWS;
    for (let node = 1; node < model.count && budget > 0; node += 1) {
      const count = model.childCount[node]!;
      if (count > 0) {
        this.expanded.add(node);
        budget -= Math.min(count, CHILD_PAGE);
      }
    }
    this.rebuildRows();
    this.hooks.onExpandChange();
  }

  collapseAll(): void {
    this.expanded.clear();
    this.shown.clear();
    this.rebuildRows();
    this.element.scrollTop = 0;
    this.hooks.onExpandChange();
  }

  // ---- Find ----

  /** Finds nodes whose name or text contains `query`, ignoring case. Nothing is selected. */
  find(query: string): FindState {
    const { model } = this;
    this.matchSet = new Set();
    this.matchesCapped = false;
    const needle = query.toLowerCase();
    if (needle === '') {
      this.matches = new Int32Array(0);
      this.render();
      return this.findState();
    }
    const nameHit = model.names.map((name) => name.toLowerCase().includes(needle));
    const found: number[] = [];
    for (let node = 1; node < model.count; node += 1) {
      const nameId = model.nameId[node]!;
      let hit = nameId >= 0 && nameHit[nameId]!;
      const valueId = model.valueId[node]!;
      // An element's value is its namespace, which the row shows but find leaves out.
      if (!hit && valueId >= 0 && model.kind[node] !== NodeKind.Element) {
        hit = model.values[valueId]!.toLowerCase().includes(needle);
      }
      if (!hit) continue;
      if (found.length >= MAX_MATCHES) {
        this.matchesCapped = true;
        break;
      }
      found.push(node);
    }
    this.matches = Int32Array.from(found);
    this.matchSet = new Set(found);
    this.render();
    return this.findState();
  }

  private findState(): FindState {
    const selected = this.selectedNode;
    const at = selected >= 0 ? this.matches.indexOf(selected) : -1;
    return { total: this.matches.length, current: at + 1, capped: this.matchesCapped };
  }

  /** Moves the selection to the next or previous match after the selected node. */
  findStep(direction: 1 | -1): FindState {
    if (this.matches.length === 0) return this.findState();
    const from = this.selectedNode;
    let target = -1;
    if (direction === 1) {
      target = this.matches.find((node) => node > from) ?? this.matches[0]!;
    } else {
      for (let i = this.matches.length - 1; i >= 0; i -= 1) {
        if (this.matches[i]! < from) {
          target = this.matches[i]!;
          break;
        }
      }
      if (target < 0) target = this.matches[this.matches.length - 1]!;
    }
    this.selectNode(target);
    return this.findState();
  }

  // ---- Input ----

  private rowAt(event: Event): number {
    const target = event.target as HTMLElement | null;
    const rowElement = target?.closest<HTMLElement>('.kd-tree-row');
    return rowElement ? Number(rowElement.dataset.row) : -1;
  }

  private onClick(event: MouseEvent): void {
    const index = this.rowAt(event);
    if (index < 0) return;
    this.select(index);
    const target = event.target as HTMLElement;
    if (target.classList.contains('kd-tree-twisty') || isMoreRow(this.rows[index]!)) {
      this.toggleRow(index);
    }
    this.element.focus();
  }

  private onDoubleClick(event: MouseEvent): void {
    const index = this.rowAt(event);
    if (index >= 0 && !isMoreRow(this.rows[index]!)) this.toggleRow(index);
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.rows.length === 0) return;
    const current = this.hasSelection ? this.selectedRow : -1;
    const page = Math.max(1, Math.floor((this.element.clientHeight || 400) / ROW_HEIGHT) - 1);
    const row = current >= 0 ? this.rows[current]! : 0;
    switch (event.key) {
      case 'ArrowDown':
        this.select(current + 1);
        break;
      case 'ArrowUp':
        this.select(current < 0 ? 0 : current - 1);
        break;
      case 'PageDown':
        this.select(current + page);
        break;
      case 'PageUp':
        this.select(current - page);
        break;
      case 'Home':
        this.select(0);
        break;
      case 'End':
        this.select(this.rows.length - 1);
        break;
      case 'ArrowRight':
        if (current < 0 || isMoreRow(row)) break;
        if (this.model.childCount[row]! > 0 && !this.expanded.has(row)) this.toggleRow(current);
        else if (this.expanded.has(row)) this.select(current + 1);
        break;
      case 'ArrowLeft':
        if (current < 0) break;
        if (!isMoreRow(row) && this.expanded.has(row)) this.toggleRow(current);
        else this.selectParent(current);
        break;
      case 'Enter':
        if (current < 0) break;
        if (isMoreRow(row)) this.toggleRow(current);
        else this.hooks.onActivate(row);
        break;
      case ' ':
        if (current >= 0) this.toggleRow(current);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private selectParent(index: number): void {
    const row = this.rows[index]!;
    const parent = isMoreRow(row) ? moreRowParent(row) : this.model.parent[row]!;
    if (parent <= 0) return;
    const at = this.rows.indexOf(parent);
    if (at >= 0) this.select(at);
  }
}
