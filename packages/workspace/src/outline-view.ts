import type {
  DocumentSymbol,
  SidebarTranslate,
  SidebarView,
  SidebarViewInstance,
  WorkbenchServices,
} from '@kentedesk/contracts';

export const OUTLINE_VIEW_ID = 'workspace.outline';

/** Subscribes to symbolsChanged() calls from any tab of the window. */
export type SymbolsChangedSource = (listener: (tabId: string) => void) => () => void;

/**
 * The outline of the active tab as a tree: one item per symbol, nested by
 * its level. Arrow keys move between items, Enter or a click moves the
 * cursor in the tab. Built with plain DOM so any tab kind can feed it.
 */
export class OutlineView implements SidebarViewInstance {
  private readonly root: HTMLElement;
  private readonly tree: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly unsubscribe: Array<() => void> = [];
  private symbols: readonly DocumentSymbol[] = [];
  private tabId: string | null = null;
  private focused = 0;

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
    this.tabId = active?.tabId ?? null;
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
    const minLevel = Math.min(...this.symbols.map((s) => s.level));
    this.symbols.forEach((symbol, index) => {
      const item = doc.createElement('li');
      item.className = 'kd-outline-item';
      item.setAttribute('role', 'treeitem');
      item.dataset['index'] = String(index);
      const level = symbol.level - minLevel + 1;
      item.setAttribute('aria-level', String(level));
      item.style.paddingInlineStart = `${8 + (level - 1) * 12}px`;
      item.textContent = symbol.name;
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
      item.tabIndex = index === this.focused ? 0 : -1;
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
      case 'Home':
        this.moveFocus(0);
        break;
      case 'End':
        this.moveFocus(this.symbols.length - 1);
        break;
      case 'Enter':
      case ' ':
        this.activate(this.focused);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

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
