import type {
  DocumentSymbol,
  SidebarTranslate,
  SidebarView,
  SidebarViewInstance,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { createIcon, type IconName } from '@boafodesk/ui/icons';

export const OUTLINE_VIEW_ID = 'workspace.outline';

const TYPE_AHEAD_RESET_MS = 600;

const SYMBOL_ICONS: Record<DocumentSymbol['kind'], IconName> = {
  heading: 'symbolHeading',
  function: 'symbolFunction',
  class: 'symbolClass',
  variable: 'symbolVariable',
  other: 'symbolOther',
};

export interface OutlineNode {
  /** 1-based depth in the tree. */
  readonly level: number;
  /** Index of the parent symbol, or -1 at the top. */
  readonly parent: number;
  /** 1-based position among the siblings, and their count. */
  readonly posInSet: number;
  readonly setSize: number;
}

/**
 * Turns the flat list of symbol levels into a tree. A symbol's parent is the
 * nearest earlier symbol with a lower level, so a skipped level (a level 1
 * heading followed by a level 3 one) still nests one step deeper.
 */
export function outlineTree(levels: readonly number[]): OutlineNode[] {
  const parents: number[] = [];
  const depths: number[] = [];
  const stack: number[] = [];
  levels.forEach((level, index) => {
    while (stack.length > 0 && levels[stack[stack.length - 1]!]! >= level) stack.pop();
    const parent = stack.length > 0 ? stack[stack.length - 1]! : -1;
    parents.push(parent);
    depths.push(parent < 0 ? 1 : depths[parent]! + 1);
    stack.push(index);
  });
  const counts = new Map<number, number>();
  const positions = parents.map((parent) => {
    const position = (counts.get(parent) ?? 0) + 1;
    counts.set(parent, position);
    return position;
  });
  return levels.map((_, index) => ({
    level: depths[index]!,
    parent: parents[index]!,
    posInSet: positions[index]!,
    setSize: counts.get(parents[index]!)!,
  }));
}

/** Subscribes to symbolsChanged() calls from any tab of the window. */
export type SymbolsChangedSource = (listener: (tabId: string) => void) => () => void;

/**
 * The outline of the active tab as a tree: one item per symbol, nested by
 * its level. Up and Down move between items, Left moves to the parent, and
 * Enter or a click moves the cursor in the tab. Built with plain DOM so any tab kind can feed it.
 */
export class OutlineView implements SidebarViewInstance {
  private readonly root: HTMLElement;
  private readonly tree: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly unsubscribe: Array<() => void> = [];
  private symbols: readonly DocumentSymbol[] = [];
  private nodes: readonly OutlineNode[] = [];
  private tabId: string | null = null;
  private focused = 0;
  private typed = '';
  private typedAt = 0;

  constructor(
    host: HTMLElement,
    private readonly services: WorkbenchServices,
    private readonly t: SidebarTranslate,
    onSymbolsChanged: SymbolsChangedSource,
  ) {
    const doc = host.ownerDocument;
    this.root = doc.createElement('div');
    this.root.className = 'kd-outline';
    // Focus target when the outline is empty, so showing the view still moves focus.
    this.root.tabIndex = -1;
    this.tree = doc.createElement('ul');
    this.tree.className = 'kd-outline-tree';
    this.tree.setAttribute('role', 'tree');
    this.tree.setAttribute('aria-label', t('outlineTree'));
    this.empty = doc.createElement('p');
    this.empty.className = 'kd-outline-empty';
    this.root.append(this.tree, this.empty);
    host.append(this.root);

    this.tree.addEventListener('keydown', this.onKeyDown);
    this.tree.addEventListener('click', this.onClick);
    this.unsubscribe.push(
      services.onActiveTabChange(() => this.refresh()),
      onSymbolsChanged((tabId) => {
        if (tabId === this.tabId) this.refresh();
      }),
    );
    this.refresh();
  }

  focus(): void {
    const item = this.items()[this.focused];
    if (item) item.focus();
    else this.root.focus();
  }

  dispose(): void {
    for (const off of this.unsubscribe.splice(0)) off();
    this.tree.removeEventListener('keydown', this.onKeyDown);
    this.tree.removeEventListener('click', this.onClick);
    this.root.remove();
  }

  /** Rebuilds the tree from the active tab's symbols. */
  refresh(): void {
    const active = this.services.activeTab();
    const nextTabId = active?.tabId ?? null;
    if (nextTabId !== this.tabId) {
      this.focused = 0;
      this.typed = '';
      this.typedAt = 0;
    }
    this.tabId = nextTabId;
    const instance = active?.instance ?? null;
    const hadFocus = this.tree.contains(this.root.ownerDocument.activeElement);
    this.symbols = instance?.getSymbols ? instance.getSymbols() : [];
    this.tree.replaceChildren();
    if (!active) this.empty.textContent = this.t('outlineNoTab');
    else if (!instance?.getSymbols) this.empty.textContent = this.t('outlineUnsupported');
    else if (this.symbols.length === 0) this.empty.textContent = this.t('outlineEmpty');
    else this.empty.textContent = '';
    this.empty.hidden = this.symbols.length > 0;
    this.tree.hidden = this.symbols.length === 0;

    const doc = this.root.ownerDocument;
    this.nodes = outlineTree(this.symbols.map((symbol) => symbol.level));
    this.symbols.forEach((symbol, index) => {
      const node = this.nodes[index]!;
      const item = doc.createElement('li');
      item.className = 'kd-outline-item';
      item.setAttribute('role', 'treeitem');
      item.dataset['index'] = String(index);
      item.setAttribute('aria-level', String(node.level));
      item.setAttribute('aria-setsize', String(node.setSize));
      item.setAttribute('aria-posinset', String(node.posInSet));
      item.style.paddingInlineStart = `${8 + Math.min(node.level - 1, 6) * 12}px`;
      item.title = symbol.name;
      const icon = createIcon(
        SYMBOL_ICONS[symbol.kind],
        { size: 14, className: 'kd-outline-icon' },
        doc,
      );
      const label = doc.createElement('span');
      label.className = 'kd-outline-label';
      label.textContent = symbol.name;
      item.append(icon, label);
      this.tree.append(item);
    });
    this.focused = Math.min(this.focused, Math.max(this.symbols.length - 1, 0));
    this.updateTabStops();
    if (hadFocus) this.focus();
  }

  private items(): HTMLElement[] {
    return [...this.tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  }

  private updateTabStops(): void {
    this.items().forEach((item, index) => {
      const selected = index === this.focused;
      item.tabIndex = selected ? 0 : -1;
      item.setAttribute('aria-selected', String(selected));
    });
  }

  private moveFocus(index: number): void {
    const items = this.items();
    if (items.length === 0) return;
    this.focused = Math.max(0, Math.min(items.length - 1, index));
    this.updateTabStops();
    items[this.focused]?.focus();
  }

  private activate(index: number): void {
    const symbol = this.symbols[index];
    const tabId = this.tabId;
    if (!symbol || tabId === null) return;
    this.services.focusTab(tabId);
    const instance = this.services.activeTab()?.instance;
    instance?.reveal?.(symbol.location);
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    switch (event.key) {
      case 'ArrowDown':
        this.moveFocus(this.focused + 1);
        break;
      case 'ArrowUp':
        this.moveFocus(this.focused - 1);
        break;
      case 'ArrowLeft': {
        const parent = this.nodes[this.focused]?.parent ?? -1;
        if (parent >= 0) this.moveFocus(parent);
        break;
      }
      case 'ArrowRight': {
        const child = this.nodes.findIndex(
          (node, index) => index > this.focused && node.parent === this.focused,
        );
        if (child >= 0) this.moveFocus(child);
        break;
      }
      case 'Home':
        this.moveFocus(0);
        break;
      case 'End':
        this.moveFocus(this.symbols.length - 1);
        break;
      case 'Enter':
        this.activate(this.focused);
        break;
      case ' ':
        // Space acts like Enter, except inside a type-ahead name such as "my symbol".
        if (this.typingAhead()) {
          if (!this.typeAhead(event)) return;
        } else {
          this.activate(this.focused);
        }
        break;
      default:
        if (!this.typeAhead(event)) return;
    }
    event.preventDefault();
  };

  private typingAhead(): boolean {
    return this.typed !== '' && Date.now() - this.typedAt <= TYPE_AHEAD_RESET_MS;
  }

  private typeAhead(event: KeyboardEvent): boolean {
    if (
      this.symbols.length === 0 ||
      event.key.length !== 1 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return false;
    }
    const now = Date.now();
    this.typed = now - this.typedAt > TYPE_AHEAD_RESET_MS ? event.key : this.typed + event.key;
    this.typedAt = now;
    const query = this.typed.toLowerCase();
    // A single letter moves past the current item; a longer query may stay on it.
    const start = this.typed.length === 1 ? this.focused + 1 : this.focused;
    for (let i = 0; i < this.symbols.length; i++) {
      const candidateIndex = (start + i) % this.symbols.length;
      if (this.symbols[candidateIndex]?.name.toLowerCase().startsWith(query)) {
        this.moveFocus(candidateIndex);
        break;
      }
    }
    return true;
  }

  private readonly onClick = (event: MouseEvent): void => {
    const item = (event.target as Element | null)?.closest<HTMLElement>('[role="treeitem"]');
    if (!item) return;
    const index = Number(item.dataset['index']);
    this.focused = index;
    this.updateTabStops();
    this.activate(index);
  };
}

/** The outline sidebar view, wired to the window's symbolsChanged() calls. */
export function createOutlineView(onSymbolsChanged: SymbolsChangedSource): SidebarView {
  return {
    id: OUTLINE_VIEW_ID,
    titleKey: 'workspace:outline',
    order: 100,
    render: (host, services, t) => new OutlineView(host, services, t, onSymbolsChanged),
  };
}
