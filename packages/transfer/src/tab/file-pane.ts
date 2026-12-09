import type { RemoteEntry } from '@boafodesk/contracts';
import { createIcon } from '@boafodesk/ui/icons';
import { formatSize } from '../paths';
import { button, el, errorText, uniqueId, type Translate } from './dom';

export type PaneSide = 'local' | 'remote';

/** Drag data type for files dragged from one pane to the other. */
export const PANE_DRAG_TYPE = 'application/x-boafodesk-transfer';

interface PaneDrag {
  readonly side: PaneSide;
  readonly paths: string[];
}

/** How a pane reads folders and builds paths on its side. */
export interface PaneSource {
  list(path: string): Promise<{ path: string; entries: RemoteEntry[] }>;
  join(folder: string, name: string): string;
  parent(path: string): string;
  isRoot(path: string): boolean;
  resolveTyped(current: string, typed: string): string;
}

export interface FilePaneOptions {
  readonly side: PaneSide;
  readonly t: Translate;
  readonly source: PaneSource;
  readonly label: string;
  readonly pathLabel: string;
  /** Enter or double click on an entry that is not a folder. */
  openFile?(path: string): void;
  /** The Delete key. */
  deleteSelection?(): void;
  /** F2. */
  renameSelection?(): void;
  /** Paths dragged from the other pane were dropped on this one. */
  receive(paths: string[]): void;
  /** Files dragged from outside the app were dropped on this one. */
  receiveFiles?(files: File[]): void;
  /** A folder was listed. */
  navigated(path: string): void;
  selectionChanged?(): void;
}

const isFolder = (entry: RemoteEntry): boolean =>
  entry.type === 'directory' || entry.type === 'symlink';

/**
 * One side of the transfer view: a folder listing with a path field.
 *
 * List keyboard: up and down move, shift with them extends the selection,
 * space toggles an item, Home and End jump, Ctrl or Cmd+A selects all, Enter
 * opens a folder, Backspace goes up, F2 renames and Delete deletes where the
 * pane allows it. Entries can be dragged to the other pane.
 */
export class FilePane {
  readonly element: HTMLElement;
  /** Buttons for this side, filled in by the tab. */
  readonly toolbar: HTMLElement;
  private readonly pathInput: HTMLInputElement;
  private readonly upButton: HTMLButtonElement;
  private readonly errorLine: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly listStatus: HTMLElement;
  private readonly table: HTMLElement;
  private readonly list: HTMLUListElement;
  private currentPath: string | null = null;
  private entries: RemoteEntry[] = [];
  private loading = false;
  private selected = new Set<string>();
  private anchor = 0;
  private focusIndex = 0;
  private loadId = 0;

  constructor(private readonly options: FilePaneOptions) {
    const { t } = options;
    const pathId = uniqueId(`kd-transfer-${options.side}-path`);
    this.toolbar = el('div', {
      class: 'kd-sftp-row',
      role: 'toolbar',
      'aria-label': t(options.side === 'local' ? 'localActions' : 'remoteActions'),
    });
    this.upButton = button(t('up'), () => this.goUp());
    const refresh = button(t('refresh'), () => void this.refresh());
    this.pathInput = el('input', {
      id: pathId,
      type: 'text',
      class: 'kd-input kd-sftp-input',
      'aria-label': options.pathLabel,
      spellcheck: 'false',
    });
    this.pathInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const current = this.currentPath ?? '';
        void this.navigate(options.source.resolveTyped(current, this.pathInput.value));
      } else if (event.key === 'Escape') {
        this.pathInput.value = this.currentPath ?? '';
      }
    });
    this.errorLine = el('p', { class: 'kd-sftp-error', role: 'alert' });
    this.notice = el('div', { class: 'kd-sftp-notice', role: 'status', hidden: '' });
    this.listStatus = el('p', {
      class: 'kd-sftp-list-status kd-empty-state',
      'aria-live': 'polite',
      hidden: '',
    });
    this.list = el('ul', {
      class: 'kd-sftp-list kd-transfer-list',
      role: 'listbox',
      'aria-multiselectable': 'true',
      'aria-label': options.label,
      tabindex: '0',
    });
    this.list.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.list.addEventListener('focus', (event) => {
      // The list itself is a tab stop only while it is empty.
      if (event.target === this.list) this.itemAt(this.focusIndex)?.focus();
    });
    const columns = el(
      'div',
      { class: 'kd-transfer-columns', 'aria-hidden': 'true' },
      el('span', { class: 'kd-transfer-col-name' }, t('columnName')),
      el('span', { class: 'kd-transfer-col-size' }, t('columnSize')),
      el('span', { class: 'kd-transfer-col-modified' }, t('columnModified')),
    );
    this.table = el('div', { class: 'kd-transfer-table' }, columns, this.listStatus, this.list);
    this.element = el(
      'section',
      { class: `kd-transfer-pane kd-transfer-${options.side}`, 'aria-label': options.label },
      this.toolbar,
      el('div', { class: 'kd-sftp-row' }, this.upButton, refresh, this.pathInput),
      this.errorLine,
      this.notice,
      this.table,
    );
    this.element.addEventListener('dragover', (event) => this.onDragOver(event));
    this.element.addEventListener('dragleave', (event) => {
      if (event.relatedTarget instanceof Node && this.element.contains(event.relatedTarget)) return;
      this.element.classList.remove('kd-sftp-dropping');
    });
    this.element.addEventListener('drop', (event) => this.onDrop(event));
    this.renderList();
  }

  get path(): string | null {
    return this.currentPath;
  }

  /**
   * Makes the selection match a right-click, as file managers do: a row that
   * is not selected becomes the only selection, a selected row keeps the
   * selection as it is, and empty space in the list clears it. A target
   * outside the list, such as the path field, changes nothing.
   */
  selectForMenu(target: Element): void {
    if (!this.list.contains(target)) return;
    const row = target.closest<HTMLElement>('[role=option]');
    const index = row ? [...this.list.querySelectorAll('[role=option]')].indexOf(row) : -1;
    const entry = this.entries[index];
    if (!entry) {
      this.selected = new Set();
      this.syncListState(false);
      return;
    }
    this.focusIndex = index;
    if (!this.selected.has(entry.name)) this.selectOnly(index);
    this.syncListState(true);
  }

  selectedEntries(): RemoteEntry[] {
    return this.entries.filter((entry) => this.selected.has(entry.name));
  }

  selectedPaths(): string[] {
    const folder = this.currentPath;
    if (folder === null) return [];
    return this.selectedEntries().map((entry) => this.options.source.join(folder, entry.name));
  }

  /** Lists a folder. Resolves false and keeps the old listing if it fails. */
  async navigate(path: string): Promise<boolean> {
    const loadId = (this.loadId += 1);
    this.loading = true;
    this.updateListStatus();
    try {
      const listed = await this.options.source.list(path);
      if (loadId !== this.loadId) return false;
      this.loading = false;
      const sameFolder = listed.path === this.currentPath;
      this.currentPath = listed.path;
      this.entries = listed.entries;
      const names = new Set(listed.entries.map((entry) => entry.name));
      this.selected = sameFolder
        ? new Set([...this.selected].filter((name) => names.has(name)))
        : new Set();
      if (!sameFolder) {
        this.focusIndex = 0;
        this.anchor = 0;
      }
      this.focusIndex = Math.min(this.focusIndex, Math.max(0, this.entries.length - 1));
      this.errorLine.textContent = '';
      this.hideNotice();
      this.pathInput.value = listed.path;
      this.renderList();
      this.options.navigated(listed.path);
      return true;
    } catch (error) {
      if (loadId === this.loadId) {
        this.loading = false;
        this.updateListStatus();
        this.errorLine.textContent = errorText(error);
        this.pathInput.value = this.currentPath ?? '';
      }
      return false;
    }
  }

  refresh(): Promise<boolean> {
    return this.currentPath === null ? Promise.resolve(false) : this.navigate(this.currentPath);
  }

  /** Replaces the listing with a message and optional controls, e.g. "choose a folder". */
  showNotice(message: string, ...controls: HTMLElement[]): void {
    this.notice.replaceChildren(el('span', {}, message), ...controls);
    this.notice.hidden = false;
    this.table.hidden = true;
  }

  showError(error: unknown): void {
    this.errorLine.textContent = errorText(error);
  }

  focus(): void {
    if (!this.table.hidden) {
      (this.itemAt(this.focusIndex) ?? this.list).focus();
      return;
    }
    const control = this.notice.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (control ?? this.pathInput).focus();
  }

  private updateListStatus(): void {
    if (this.loading) {
      this.listStatus.textContent = this.options.t('folderLoading');
      this.listStatus.hidden = false;
      return;
    }
    if (this.currentPath !== null && this.entries.length === 0) {
      this.listStatus.textContent = this.options.t('folderEmpty');
      this.listStatus.hidden = false;
      return;
    }
    this.listStatus.hidden = true;
    this.listStatus.textContent = '';
  }

  private hideNotice(): void {
    this.notice.hidden = true;
    this.notice.replaceChildren();
    this.table.hidden = false;
  }

  private goUp(): void {
    const path = this.currentPath;
    if (path !== null && !this.options.source.isRoot(path)) {
      void this.navigate(this.options.source.parent(path));
    }
  }

  private itemAt(index: number): HTMLElement | null {
    return this.list.querySelectorAll<HTMLElement>('[role=option]')[index] ?? null;
  }

  private renderList(): void {
    this.list.replaceChildren(
      ...this.entries.map((entry, index) => this.entryElement(entry, index)),
    );
    this.list.tabIndex = this.entries.length === 0 ? 0 : -1;
    this.updateListStatus();
    const path = this.currentPath;
    this.upButton.disabled = path === null || this.options.source.isRoot(path);
    this.options.selectionChanged?.();
  }

  private entryElement(entry: RemoteEntry, index: number): HTMLLIElement {
    const isDirectory = entry.type === 'directory';
    const isSymlink = entry.type === 'symlink';
    const iconName = isDirectory ? 'folder' : isSymlink ? 'symlink' : 'file';
    const icon = createIcon(iconName, { size: 16, className: 'kd-sftp-icon' });
    const modifiedDate = entry.mtimeMs > 0 ? new Date(entry.mtimeMs) : null;
    const modified = modifiedDate
      ? new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(
          modifiedDate,
        )
      : '';
    const modifiedTitle = modifiedDate ? modifiedDate.toLocaleString() : '';
    const size = entry.type === 'file' ? formatSize(entry.size) : '';
    const item = el(
      'li',
      {
        role: 'option',
        class: 'kd-sftp-item kd-transfer-item',
        draggable: 'true',
        'aria-selected': String(this.selected.has(entry.name)),
        tabindex: index === this.focusIndex ? '0' : '-1',
      },
      // The row's text is its accessible name, so what is read matches what is
      // shown. A folder's name ends with "/".
      el(
        'span',
        { class: 'kd-sftp-name kd-transfer-col-name' },
        icon,
        el('span', { class: 'kd-sftp-name-text' }, isDirectory ? `${entry.name}/` : entry.name),
      ),
      el('span', { class: 'kd-sftp-size kd-transfer-col-size' }, size),
      el(
        'span',
        {
          class: 'kd-sftp-size kd-transfer-col-modified',
          ...(modifiedTitle ? { title: modifiedTitle } : {}),
        },
        modified,
      ),
    );
    item.addEventListener('click', (event) => {
      this.focusIndex = index;
      if (event.shiftKey) this.selectRange(index);
      else if (event.ctrlKey || event.metaKey) this.toggleAt(index);
      else this.selectOnly(index);
      this.syncListState(true);
    });
    item.addEventListener('dblclick', () => this.open(entry));
    item.addEventListener('dragstart', (event) => {
      if (!this.selected.has(entry.name)) {
        this.focusIndex = index;
        this.selectOnly(index);
        this.syncListState(false);
      }
      const drag: PaneDrag = { side: this.options.side, paths: this.selectedPaths() };
      event.dataTransfer?.setData(PANE_DRAG_TYPE, JSON.stringify(drag));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
    });
    return item;
  }

  private selectOnly(index: number): void {
    const entry = this.entries[index];
    this.selected = entry ? new Set([entry.name]) : new Set();
    this.anchor = index;
  }

  private selectRange(index: number): void {
    const [from, to] = index < this.anchor ? [index, this.anchor] : [this.anchor, index];
    this.selected = new Set(this.entries.slice(from, to + 1).map((entry) => entry.name));
  }

  private toggleAt(index: number): void {
    const entry = this.entries[index];
    if (!entry) return;
    if (this.selected.has(entry.name)) this.selected.delete(entry.name);
    else this.selected.add(entry.name);
    this.anchor = index;
  }

  /** Updates aria-selected and the tab stop without rebuilding the list. */
  private syncListState(focus: boolean): void {
    this.list.querySelectorAll<HTMLElement>('[role=option]').forEach((item, index) => {
      const entry = this.entries[index];
      item.setAttribute(
        'aria-selected',
        String(entry !== undefined && this.selected.has(entry.name)),
      );
      item.tabIndex = index === this.focusIndex ? 0 : -1;
      if (focus && index === this.focusIndex) item.focus();
    });
    this.options.selectionChanged?.();
  }

  private open(entry: RemoteEntry): void {
    const folder = this.currentPath;
    if (folder === null) return;
    const path = this.options.source.join(folder, entry.name);
    if (isFolder(entry)) void this.navigate(path);
    else this.options.openFile?.(path);
  }

  private onKeyDown(event: KeyboardEvent): void {
    const last = this.entries.length - 1;
    const move = (target: number): void => {
      if (last < 0) return;
      this.focusIndex = Math.max(0, Math.min(last, target));
      if (event.shiftKey) this.selectRange(this.focusIndex);
      else this.selectOnly(this.focusIndex);
      this.syncListState(true);
    };
    const entry = this.entries[this.focusIndex];
    switch (event.key) {
      case 'ArrowDown':
        move(this.focusIndex + 1);
        break;
      case 'ArrowUp':
        move(this.focusIndex - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(last);
        break;
      case ' ':
        this.toggleAt(this.focusIndex);
        this.syncListState(false);
        break;
      case 'a':
      case 'A':
        if (!(event.ctrlKey || event.metaKey)) return;
        this.selected = new Set(this.entries.map((item) => item.name));
        this.syncListState(false);
        break;
      case 'Enter':
        if (entry) this.open(entry);
        break;
      case 'Backspace':
        this.goUp();
        break;
      case 'F2':
        if (!this.options.renameSelection) return;
        this.options.renameSelection();
        break;
      case 'Delete':
        if (!this.options.deleteSelection) return;
        if (this.selected.size > 0) this.options.deleteSelection();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private accepts(event: DragEvent): boolean {
    const types = event.dataTransfer?.types ?? [];
    return (
      types.includes(PANE_DRAG_TYPE) ||
      (this.options.receiveFiles !== undefined && types.includes('Files'))
    );
  }

  private onDragOver(event: DragEvent): void {
    if (!this.accepts(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    this.element.classList.add('kd-sftp-dropping');
  }

  private onDrop(event: DragEvent): void {
    this.element.classList.remove('kd-sftp-dropping');
    const data = event.dataTransfer;
    if (!data || !this.accepts(event)) return;
    event.preventDefault();
    const raw = data.getData(PANE_DRAG_TYPE);
    if (raw !== '') {
      const drag = parseDrag(raw);
      if (drag && drag.side !== this.options.side && drag.paths.length > 0) {
        this.options.receive(drag.paths);
      }
      return;
    }
    const files = [...data.files];
    if (files.length > 0) this.options.receiveFiles?.(files);
  }
}

function parseDrag(raw: string): PaneDrag | null {
  try {
    const value = JSON.parse(raw) as Partial<PaneDrag>;
    if (
      (value.side === 'local' || value.side === 'remote') &&
      Array.isArray(value.paths) &&
      value.paths.every((path) => typeof path === 'string')
    ) {
      return { side: value.side, paths: value.paths };
    }
  } catch {
    // Drag data from another app that happens to use our type: ignore it.
  }
  return null;
}
