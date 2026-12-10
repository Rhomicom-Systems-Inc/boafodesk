import type {
  BoafodeskApi,
  SidebarTranslate,
  SidebarView,
  SidebarViewInstance,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { createIcon } from '@boafodesk/ui/icons';
import './file-tree.css';

export const FILE_TREE_VIEW_ID = 'files.tree';

/** Typed letters within this pause search together, e.g. "re" for "readme". */
const TYPE_AHEAD_RESET_MS = 600;

interface TreeNode {
  readonly path: string;
  readonly name: string;
  readonly isDirectory: boolean;
  readonly parent: TreeNode | null;
  readonly item: HTMLLIElement;
  readonly label: HTMLSpanElement;
  twisty: SVGSVGElement | null;
  icon: SVGSVGElement;
  group: HTMLUListElement | null;
  expanded: boolean;
  /** Bumped on each load, so a slow listing cannot overwrite a newer one. */
  loadId: number;
}

function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The last part of a path, or the path itself for a root such as "/". */
export function baseName(path: string): string {
  const parts = path.split(/[/\\]/).filter((part) => part !== '');
  return parts.at(-1) ?? path;
}

/** Joins a child name to a folder path, with the separator the folder already uses. */
export function joinPath(folder: string, name: string): string {
  const sep = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return folder.endsWith(sep) ? folder + name : folder + sep + name;
}

let nextId = 0;

/**
 * The project folders and their files as a tree. Folders load one level at
 * a time when opened, and reload every time they are opened, so the tree
 * catches up with changes on disk without watching whole folders.
 *
 * Keyboard: up and down move, right opens a folder or goes to its first
 * child, left closes a folder or goes to its parent, Home and End jump,
 * Enter opens a file or toggles a folder, and typing letters jumps to the
 * next matching name. One item is in the tab order at a time.
 */
export class FileTree implements SidebarViewInstance {
  private readonly root: HTMLDivElement;
  private readonly tree: HTMLUListElement;
  private readonly empty: HTMLParagraphElement;
  private readonly removeButton: HTMLButtonElement;
  private readonly nodes = new Map<HTMLLIElement, TreeNode>();
  private roots: TreeNode[] = [];
  private readonly expandedPaths = new Set<string>();
  private active: TreeNode | null = null;
  private typed = '';
  private typedAt = 0;
  private readonly offProjects: () => void;
  private disposed = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly services: WorkbenchServices,
    private readonly t: SidebarTranslate,
    private readonly api: BoafodeskApi = boafodesk(),
  ) {
    this.root = document.createElement('div');
    this.root.className = 'kd-files';

    const toolbar = document.createElement('div');
    toolbar.className = 'kd-files-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', t('files:toolbarLabel'));
    const addButton = this.button(t('files:addFolder'), () => void this.addFolder());
    this.removeButton = this.button(t('files:removeFolder'), () => void this.removeFolder());
    this.removeButton.title = t('files:removeFolderHint');
    toolbar.append(addButton, this.removeButton);
    toolbar.addEventListener('keydown', (event) => {
      const buttons = [addButton, this.removeButton].filter((button) => !button.disabled);
      const index = buttons.indexOf(this.root.ownerDocument.activeElement as HTMLButtonElement);
      if (index === -1 || buttons.length === 0) return;
      let next = -1;
      if (event.key === 'ArrowRight') next = (index + 1) % buttons.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = buttons.length - 1;
      if (next === -1) return;
      event.preventDefault();
      buttons[next]?.focus();
    });

    this.empty = document.createElement('p');
    this.empty.className = 'kd-files-empty';
    this.empty.textContent = t('files:empty');

    this.tree = document.createElement('ul');
    this.tree.className = 'kd-files-tree';
    this.tree.setAttribute('role', 'tree');
    this.tree.setAttribute('aria-label', t('files:treeLabel'));
    this.tree.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.tree.addEventListener('click', (event) => this.onClick(event));

    this.root.append(toolbar, this.empty, this.tree);
    host.append(this.root);

    this.offProjects = services.projects.onChange((folders) => this.setRoots(folders));
    this.setRoots(services.projects.list());
  }

  focus(): void {
    const target = this.active ?? this.roots[0];
    if (target) target.item.focus();
    else this.root.querySelector('button')?.focus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offProjects();
    this.root.remove();
  }

  /** Shows these project folders, keeping the open state of ones already shown. */
  setRoots(folders: readonly string[]): void {
    const kept = new Map(this.roots.map((node) => [node.path, node]));
    const roots = folders.map(
      (path) => kept.get(path) ?? this.createNode(path, baseName(path), true, null),
    );
    for (const node of this.roots) {
      if (!folders.includes(node.path)) this.forget(node);
    }
    this.roots = roots;
    this.tree.replaceChildren(...roots.map((node) => node.item));
    this.updatePositions(roots);
    this.empty.hidden = roots.length > 0;
    this.tree.hidden = roots.length === 0;
    if (this.active && !this.tree.contains(this.active.item)) this.active = null;
    this.setActive(this.active ?? roots[0] ?? null, false);
    for (const node of roots) {
      if (this.expandedPaths.has(node.path) && !node.expanded) void this.expand(node);
    }
  }

  private button(text: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'kd-files-button';
    button.textContent = text;
    button.addEventListener('click', onClick);
    return button;
  }

  private createNode(
    path: string,
    name: string,
    isDirectory: boolean,
    parent: TreeNode | null,
  ): TreeNode {
    const item = document.createElement('li');
    item.className = 'kd-files-item';
    item.setAttribute('role', 'treeitem');
    item.tabIndex = -1;
    item.dataset['path'] = path;
    const depth = parent === null ? 1 : Number(parent.item.getAttribute('aria-level')) + 1;
    item.setAttribute('aria-level', String(depth));
    item.setAttribute('aria-selected', 'false');
    if (isDirectory) item.setAttribute('aria-expanded', 'false');

    // Named by its own label only, not by the text of its children.
    const doc = this.root.ownerDocument;
    const label = doc.createElement('span');
    label.id = `kd-files-label-${nextId++}`;
    label.className = isDirectory ? 'kd-files-row kd-files-folder' : 'kd-files-row kd-files-file';
    label.style.setProperty('--kd-files-depth', String(depth - 1));
    label.title = path;
    const twisty = isDirectory
      ? createIcon('chevronRight', { size: 12, className: 'kd-files-twisty' }, doc)
      : null;
    const icon = createIcon(
      isDirectory ? 'folder' : 'file',
      { size: 14, className: 'kd-files-icon' },
      doc,
    );
    const nameSpan = doc.createElement('span');
    nameSpan.className = 'kd-files-name';
    nameSpan.textContent = name;
    if (twisty) label.append(twisty);
    label.append(icon, nameSpan);
    item.setAttribute('aria-labelledby', label.id);
    item.append(label);

    const node: TreeNode = {
      path,
      name,
      isDirectory,
      parent,
      item,
      label,
      twisty,
      icon,
      group: null,
      expanded: false,
      loadId: 0,
    };
    this.nodes.set(item, node);
    return node;
  }

  /** Drops a node and everything under it from the lookup table. */
  private forget(node: TreeNode): void {
    this.nodes.delete(node.item);
    for (const child of this.childrenOf(node)) this.forget(child);
  }

  private childrenOf(node: TreeNode): TreeNode[] {
    if (!node.group) return [];
    return [...node.group.children].flatMap((li) => {
      const child = this.nodes.get(li as HTMLLIElement);
      return child ? [child] : [];
    });
  }

  private updatePositions(siblings: readonly TreeNode[]): void {
    siblings.forEach((node, index) => {
      node.item.setAttribute('aria-setsize', String(siblings.length));
      node.item.setAttribute('aria-posinset', String(index + 1));
    });
  }

  private updateFolderIcons(node: TreeNode): void {
    const doc = this.root.ownerDocument;
    if (node.twisty) {
      const nextTwisty = createIcon(
        node.expanded ? 'chevronDown' : 'chevronRight',
        { size: 12, className: 'kd-files-twisty' },
        doc,
      );
      node.twisty.replaceWith(nextTwisty);
      node.twisty = nextTwisty;
    }
    const nextIcon = createIcon(
      node.expanded ? 'folderOpen' : 'folder',
      { size: 14, className: 'kd-files-icon' },
      doc,
    );
    node.icon.replaceWith(nextIcon);
    node.icon = nextIcon;
  }

  private async expand(node: TreeNode): Promise<void> {
    if (!node.isDirectory) return;
    node.expanded = true;
    this.expandedPaths.add(node.path);
    node.item.setAttribute('aria-expanded', 'true');
    this.updateFolderIcons(node);
    await this.load(node);
  }

  private collapse(node: TreeNode): void {
    if (!node.isDirectory || !node.expanded) return;
    node.expanded = false;
    node.loadId++;
    this.expandedPaths.delete(node.path);
    node.item.setAttribute('aria-expanded', 'false');
    node.item.removeAttribute('aria-busy');
    this.updateFolderIcons(node);
    for (const child of this.childrenOf(node)) this.forget(child);
    node.group?.remove();
    node.group = null;
    if (this.active && !this.tree.contains(this.active.item)) this.setActive(node, true);
  }

  private async load(node: TreeNode): Promise<void> {
    const loadId = ++node.loadId;
    node.item.setAttribute('aria-busy', 'true');
    let entries;
    try {
      entries = await this.api.invoke('folder:list', { path: node.path });
    } catch (error) {
      if (this.disposed || loadId !== node.loadId) return;
      node.item.removeAttribute('aria-busy');
      this.services.showStatus(
        this.t('files:listFailed', { name: node.name, message: errorText(error) }),
      );
      this.collapse(node);
      return;
    }
    if (this.disposed || loadId !== node.loadId || !node.expanded) return;
    node.item.removeAttribute('aria-busy');

    const hadFocus = node.group?.contains(document.activeElement) ?? false;
    const activePath = this.active?.path;
    for (const child of this.childrenOf(node)) this.forget(child);
    const group = document.createElement('ul');
    group.setAttribute('role', 'group');
    const children = entries.map((entry) =>
      this.createNode(joinPath(node.path, entry.name), entry.name, entry.isDirectory, node),
    );
    if (children.length === 0) {
      const empty = this.root.ownerDocument.createElement('li');
      empty.className = 'kd-files-empty-folder';
      empty.setAttribute('role', 'presentation');
      empty.style.setProperty(
        '--kd-files-depth',
        String(Number(node.item.getAttribute('aria-level'))),
      );
      empty.textContent = this.t('files:emptyFolder');
      group.append(empty);
    } else {
      group.append(...children.map((child) => child.item));
    }
    this.updatePositions(children);
    node.group?.remove();
    node.group = group;
    node.item.append(group);

    // Keep the place of the keyboard user when a reload replaced the items.
    if (this.active && !this.tree.contains(this.active.item)) {
      const same = children.find((child) => child.path === activePath);
      this.setActive(same ?? node, hadFocus);
    }
    for (const child of children) {
      if (child.isDirectory && this.expandedPaths.has(child.path)) void this.expand(child);
    }
  }

  private visibleNodes(): TreeNode[] {
    return [...this.tree.querySelectorAll<HTMLLIElement>('li[role="treeitem"]')].flatMap((li) => {
      const node = this.nodes.get(li);
      return node ? [node] : [];
    });
  }

  private setActive(node: TreeNode | null, focus: boolean): void {
    if (this.active && this.active !== node) {
      this.active.item.tabIndex = -1;
      this.active.item.setAttribute('aria-selected', 'false');
    }
    this.active = node;
    this.removeButton.disabled = node === null;
    let root = node;
    while (root?.parent) root = root.parent;
    this.removeButton.textContent = this.t('files:removeFolder');
    if (root) {
      this.removeButton.setAttribute(
        'aria-label',
        this.t('files:removeFolderNamed', { name: root.name }),
      );
    } else {
      this.removeButton.removeAttribute('aria-label');
    }
    if (!node) return;
    node.item.tabIndex = 0;
    node.item.setAttribute('aria-selected', 'true');
    if (focus) node.item.focus();
  }

  private nodeFromEvent(event: Event): TreeNode | null {
    const item = (event.target as Element | null)?.closest('li[role="treeitem"]');
    return item ? (this.nodes.get(item as HTMLLIElement) ?? null) : null;
  }

  private onClick(event: MouseEvent): void {
    // A click on a folder's children area, such as its "Empty folder" note,
    // is not a click on the folder.
    if ((event.target as Element | null)?.closest('[role="group"], .kd-files-empty-folder')) {
      if (!(event.target as Element).closest('.kd-files-row')) return;
    }
    const node = this.nodeFromEvent(event);
    if (!node) return;
    this.setActive(node, true);
    this.activate(node);
  }

  /** Enter or click: open a file, or open and close a folder. */
  private activate(node: TreeNode): void {
    if (node.isDirectory) {
      if (node.expanded) this.collapse(node);
      else void this.expand(node);
      return;
    }
    this.services.openFile(node.path).catch((error: unknown) => {
      this.services.showStatus(
        this.t('files:openFailed', { name: node.name, message: errorText(error) }),
      );
    });
  }

  private onKeyDown(event: KeyboardEvent): void {
    const node = this.nodeFromEvent(event);
    if (!node) return;
    const visible = this.visibleNodes();
    const index = visible.indexOf(node);
    let handled = true;
    switch (event.key) {
      case 'ArrowDown':
        this.setActive(visible[index + 1] ?? node, true);
        break;
      case 'ArrowUp':
        this.setActive(visible[index - 1] ?? node, true);
        break;
      case 'Home':
        this.setActive(visible[0] ?? node, true);
        break;
      case 'End':
        this.setActive(visible.at(-1) ?? node, true);
        break;
      case 'ArrowRight':
        if (node.isDirectory && !node.expanded) void this.expand(node);
        else if (node.expanded) this.setActive(this.childrenOf(node)[0] ?? node, true);
        break;
      case 'ArrowLeft':
        if (node.expanded) this.collapse(node);
        else if (node.parent) this.setActive(node.parent, true);
        break;
      case 'Enter':
        this.activate(node);
        break;
      case ' ':
        // Space acts like Enter, except inside a type-ahead name such as "my file".
        if (this.typingAhead()) handled = this.typeAhead(event, visible, index);
        else this.activate(node);
        break;
      default:
        handled = this.typeAhead(event, visible, index);
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  private typingAhead(): boolean {
    return this.typed !== '' && Date.now() - this.typedAt <= TYPE_AHEAD_RESET_MS;
  }

  private typeAhead(event: KeyboardEvent, visible: TreeNode[], index: number): boolean {
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return false;
    const now = Date.now();
    this.typed = now - this.typedAt > TYPE_AHEAD_RESET_MS ? event.key : this.typed + event.key;
    this.typedAt = now;
    const query = this.typed.toLowerCase();
    // A single letter moves past the current item; a longer query may stay on it.
    const start = this.typed.length === 1 ? index + 1 : index;
    for (let i = 0; i < visible.length; i++) {
      const candidate = visible[(start + i) % visible.length];
      if (candidate?.name.toLowerCase().startsWith(query)) {
        this.setActive(candidate, true);
        break;
      }
    }
    return true;
  }

  private async addFolder(): Promise<void> {
    try {
      const folder = await this.services.projects.add();
      if (folder === null || this.disposed) return;
      const node = this.roots.find((root) => root.path === folder);
      if (node) this.setActive(node, true);
    } catch (error) {
      this.services.showStatus(this.t('files:addFailed', { message: errorText(error) }));
    }
  }

  private async removeFolder(): Promise<void> {
    let node = this.active;
    while (node?.parent) node = node.parent;
    if (!node) return;
    try {
      await this.services.projects.remove(node.path);
    } catch (error) {
      this.services.showStatus(
        this.t('files:removeFailed', { name: node.name, message: errorText(error) }),
      );
    }
  }
}

export const fileTreeView: SidebarView = {
  id: FILE_TREE_VIEW_ID,
  titleKey: 'files:title',
  order: 10,
  render(host, services, t) {
    return new FileTree(host, services, t);
  },
};

/** English strings, namespace "files". */
export const fileTreeStrings = {
  title: 'Files',
  toolbarLabel: 'Project folder actions',
  treeLabel: 'Project folders',
  addFolder: 'Add folder',
  removeFolder: 'Remove',
  removeFolderNamed: 'Remove {{name}}',
  removeFolderHint: 'Removes the selected project folder from this list. No files are deleted.',
  empty: 'No project folders. Add a folder to see its files here.',
  emptyFolder: 'Empty folder',
  listFailed: 'Could not read {{name}}: {{message}}',
  openFailed: 'Could not open {{name}}: {{message}}',
  addFailed: 'Could not add the folder: {{message}}',
  removeFailed: 'Could not remove {{name}}: {{message}}',
} as const;
