import {
  BINARY_COPY_MAX,
  BINARY_KIND_ID,
  BINARY_SEARCH_PATTERN_MAX,
  BINARY_TEXT_ENCODINGS,
  BYTES_READ_MAX,
  binaryTextEncodingSchema,
  type BinarySearchPattern,
  type BoafodeskApi,
  type EventPayload,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import '@boafodesk/ui/primitives.css';
import {
  baseName,
  button,
  el,
  errorText,
  formatBytes,
  hasCommandKey,
  uniqueId,
} from '../media/dom';
import { boafodesk, watchFile } from '../media/file-watch';
import '../media/media.css';
import './binary.css';
import {
  ROW_BYTES,
  encodedLength,
  formatOffset,
  hexByte,
  hexMaxTop,
  layoutText,
  maxCharBytes,
  offsetDigits,
  offsetForScrollTop,
  parseHexBytes,
  parseOffset,
  pickTopRow,
  printable,
  scrollTopFor,
  trackHeight,
  type TextRow,
} from './binary-layout';
import {
  binaryStateSchema,
  createBinaryState,
  restoreBinaryState,
  type BinaryMode,
  type BinaryState,
} from './binary-state';
import { PageCache, type PageRead } from './page-cache';

const STATUS_ID = 'viewers.binary';
/** Height of one row, matching the line height in binary.css. */
export const ROW_PX = 20;
/** Rows and columns used before the view has a size (and in tests). */
const FALLBACK_ROWS = 30;
const FALLBACK_COLUMNS = 80;
const MIN_COLUMNS = 16;
const MAX_COLUMNS = 256;
/** Most bytes read around an offset to lay out Text mode rows. */
const TEXT_WINDOW_MAX = 512 * 1024;
/** Top offset goes to the session file this long after the user stops scrolling. */
const SAVE_MS = 400;

export interface BinaryTabDeps {
  readonly api?: () => BoafodeskApi;
  /** Writes text to the clipboard. Defaults to the write-only clipboard IPC channel. */
  readonly writeClipboard?: (text: string) => Promise<void>;
  /** Makes search ids. Defaults to crypto.randomUUID. */
  readonly newId?: () => string;
}

export function createBinaryTabKind(deps: BinaryTabDeps = {}): TabKind<BinaryState> {
  return {
    id: BINARY_KIND_ID,
    titleKey: 'viewers:binary.title',
    stateSchema: binaryStateSchema,
    create: createBinaryState,
    restore: restoreBinaryState,
    render: (host, state, context) => new BinaryTab(host, state, context, deps),
  };
}

/** A cell the cursor or a selection end sits on: its first byte and how many bytes it covers. */
interface Cell {
  readonly offset: number;
  readonly length: number;
}

interface Selection {
  readonly anchor: Cell;
  readonly focus: Cell;
}

interface RunningSearch {
  readonly id: string;
  readonly length: number;
  readonly off: () => void;
}

/**
 * Shows any file as bytes, in Hex or Text mode, reading at most 1 MB at a
 * time. The view is strictly read-only (record 0033, row 13): it has no edit
 * mode, no save, and never hands its file to a text editor by itself.
 */
export class BinaryTab implements TabInstance<BinaryState> {
  private readonly root: HTMLElement;
  private readonly viewport: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly note: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly barText: HTMLElement;
  private readonly barReload: HTMLButtonElement;
  private readonly modeButtons: Record<BinaryMode, HTMLButtonElement>;
  private readonly encodingSelect: HTMLSelectElement;
  private readonly offsetInput: HTMLInputElement;
  private readonly searchKind: HTMLSelectElement;
  private readonly searchInput: HTMLInputElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly api: BoafodeskApi;
  private readonly t: TabContext['t'];
  private readonly cache: PageCache;
  private readonly cleanups: (() => void)[] = [];
  private state: BinaryState;
  private top: number;
  private size: number | null = null;
  private mtimeMs = 0;
  private missing = false;
  private visibleRows = FALLBACK_ROWS;
  private columns = FALLBACK_COLUMNS;
  private textRows: TextRow[] = [];
  private selection: Selection | null = null;
  private search: RunningSearch | null = null;
  private expectedScrollTop = -1;
  private moveSeq = 0;
  private loadSeq = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dragging: number | null = null;
  private disposed = false;

  constructor(
    host: HTMLElement,
    state: BinaryState,
    private readonly context: TabContext,
    private readonly deps: BinaryTabDeps,
  ) {
    this.api = (deps.api ?? boafodesk)();
    this.t = context.t;
    this.state = { ...state };
    this.top = state.offset;
    const name = baseName(state.path);
    context.setTitle(name);
    this.cache = new PageCache(
      (offset, length) => this.readPage(offset, length),
      (result) => this.onPageRead(result),
    );

    this.modeButtons = {
      hex: button(this.t('viewers:binary.hex'), () => void this.setMode('hex')),
      text: button(this.t('viewers:binary.text'), () => void this.setMode('text')),
    };
    const encodingId = uniqueId('kd-binary-encoding');
    this.encodingSelect = el('select', { id: encodingId, class: 'kd-input kd-binary-encoding' });
    for (const encoding of BINARY_TEXT_ENCODINGS) {
      this.encodingSelect.append(el('option', { value: encoding }, encoding.toUpperCase()));
    }
    this.encodingSelect.value = state.encoding;
    const offsetId = uniqueId('kd-binary-offset');
    this.offsetInput = el('input', {
      id: offsetId,
      class: 'kd-input kd-binary-offset-input',
      type: 'text',
      spellcheck: 'false',
      placeholder: this.t('viewers:binary.goToPlaceholder'),
    });
    const toolbar = el(
      'div',
      {
        class: 'kd-media-toolbar',
        role: 'toolbar',
        'aria-label': this.t('viewers:binary.toolbar'),
      },
      this.modeButtons.hex,
      this.modeButtons.text,
      el('label', { class: 'kd-media-check', for: encodingId }, this.t('viewers:binary.encoding')),
      this.encodingSelect,
      el('label', { class: 'kd-media-check', for: offsetId }, this.t('viewers:binary.goTo')),
      this.offsetInput,
      button(this.t('viewers:binary.go'), () => this.goToTypedOffset()),
      button(this.t('viewers:binary.copyHex'), () => void this.copy('hex')),
      button(this.t('viewers:binary.copyText'), () => void this.copy('text')),
    );

    const kindId = uniqueId('kd-binary-search-kind');
    this.searchKind = el(
      'select',
      { id: kindId, class: 'kd-input' },
      el('option', { value: 'hex' }, this.t('viewers:binary.searchHex')),
      el('option', { value: 'text' }, this.t('viewers:binary.searchText')),
    );
    const patternId = uniqueId('kd-binary-search');
    this.searchInput = el('input', {
      id: patternId,
      class: 'kd-input kd-binary-search-input',
      type: 'search',
      spellcheck: 'false',
      placeholder: this.t('viewers:binary.searchHexPlaceholder'),
    });
    this.cancelButton = button(this.t('viewers:binary.cancelSearch'), () => this.cancelSearch());
    this.cancelButton.hidden = true;
    const searchBar = el(
      'div',
      { class: 'kd-media-toolbar', role: 'search', 'aria-label': this.t('viewers:binary.search') },
      el('label', { class: 'kd-media-check', for: kindId }, this.t('viewers:binary.searchKind')),
      this.searchKind,
      el(
        'label',
        { class: 'kd-media-check', for: patternId },
        this.t('viewers:binary.searchPattern'),
      ),
      this.searchInput,
      button(this.t('viewers:binary.findNext'), () => this.startSearch()),
      this.cancelButton,
    );

    this.note = el('p', { class: 'kd-binary-note', role: 'status', 'aria-live': 'polite' });
    this.barText = el('span');
    this.barReload = button(this.t('viewers:binary.reload'), () => void this.reload());
    this.bar = el('div', { class: 'kd-binary-bar', role: 'alert' }, this.barText, this.barReload);
    this.bar.hidden = true;

    const helpId = uniqueId('kd-binary-help');
    this.rowsEl = el('div', { class: 'kd-binary-rows' });
    this.spacer = el('div', { class: 'kd-binary-spacer' });
    this.viewport = el(
      'div',
      {
        class: 'kd-binary-viewport',
        tabindex: '0',
        role: 'group',
        'aria-label': this.t('viewers:binary.viewLabel', { name }),
        'aria-describedby': helpId,
      },
      this.rowsEl,
      this.spacer,
    );
    this.root = el(
      'div',
      { class: 'kd-media kd-binary' },
      toolbar,
      searchBar,
      this.bar,
      this.note,
      el('p', { id: helpId, class: 'kd-binary-help' }, this.t('viewers:binary.help')),
      this.viewport,
    );
    host.append(this.root);
    this.showModeButtons();

    this.root.addEventListener('keydown', (event) => this.onRootKeyDown(event));
    this.viewport.addEventListener('keydown', (event) => this.onViewKeyDown(event));
    this.viewport.addEventListener('copy', (event) => {
      if (this.selection === null) return;
      event.preventDefault();
      void this.copy(this.mode());
    });
    this.viewport.addEventListener('scroll', () => this.onScroll());
    this.viewport.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.viewport.addEventListener('focus', () => this.render());
    this.viewport.addEventListener('blur', () => this.render());
    this.rowsEl.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.rowsEl.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.rowsEl.addEventListener('pointerup', (event) => this.endDrag(event));
    this.rowsEl.addEventListener('pointercancel', (event) => this.endDrag(event));
    this.encodingSelect.addEventListener('change', () => void this.setEncoding());
    this.offsetInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.goToTypedOffset();
    });
    this.searchKind.addEventListener('change', () => {
      this.searchInput.placeholder = this.t(
        this.searchKind.value === 'hex'
          ? 'viewers:binary.searchHexPlaceholder'
          : 'viewers:binary.searchTextPlaceholder',
      );
    });
    this.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.startSearch();
      } else if (event.key === 'Escape' && this.search !== null) {
        event.preventDefault();
        event.stopPropagation();
        this.cancelSearch();
      }
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.layout());
      observer.observe(this.viewport);
      this.cleanups.push(() => observer.disconnect());
    }
    this.cleanups.push(
      watchFile(this.api, state.path, (change) => this.onFileChanged(change)),
      context.services.onActiveTabChange(() => this.updateStatus()),
    );
    void this.load();
  }

  serialize(): BinaryState {
    return { ...this.state, offset: this.top };
  }

  getPath(): string {
    return this.state.path;
  }

  focus(): void {
    this.viewport.focus();
  }

  layout(): void {
    if (this.disposed) return;
    // A view showing the last row keeps showing it when its height changes.
    const atEnd = this.size !== null && this.top >= this.maxTop();
    this.measure();
    if (this.size === null) return;
    if (this.mode() === 'hex') {
      const maxTop = hexMaxTop(this.size, this.visibleRows);
      this.top = atEnd ? maxTop : Math.min(this.top, maxTop);
    }
    this.syncScrollBar();
    this.render();
  }

  close(): void {
    this.stopSearch();
  }

  dispose(): void {
    this.disposed = true;
    this.stopSearch();
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.cache.clear();
    this.context.services.setStatusItem(STATUS_ID, null);
    this.root.remove();
  }

  /** The byte offset at the top of the view. */
  topOffset(): number {
    return this.top;
  }

  /** The selected bytes as [start, end), or null. */
  selectedRange(): { start: number; end: number } | null {
    const selection = this.selection;
    if (selection === null) return null;
    const start = Math.min(selection.anchor.offset, selection.focus.offset);
    const end = Math.max(
      selection.anchor.offset + selection.anchor.length,
      selection.focus.offset + selection.focus.length,
    );
    return { start, end };
  }

  private mode(): BinaryMode {
    return this.state.mode ?? 'hex';
  }

  // ---- Loading ----

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    let stat;
    try {
      stat = await this.api.invoke('file:stat', { path: this.state.path });
    } catch (error) {
      if (seq === this.loadSeq && !this.disposed) {
        this.showNote(this.t('viewers:binary.loadFailed', { message: errorText(error) }));
      }
      return;
    }
    if (seq !== this.loadSeq || this.disposed) return;
    if (stat === null || !stat.isFile) {
      this.showMissing();
      return;
    }
    this.missing = false;
    this.size = stat.size;
    this.mtimeMs = stat.mtimeMs;
    if (this.state.mode === undefined) {
      // Hex for binary content, Text for text that is only too large for the editors.
      this.state = { ...this.state, mode: stat.looksBinary === false ? 'text' : 'hex' };
      this.showModeButtons();
      this.context.stateChanged();
    }
    this.measure();
    if (stat.size === 0) this.showNote(this.t('viewers:binary.empty'));
    await this.moveTo(this.top, 'snap');
  }

  private readPage(offset: number, length: number): Promise<PageRead | null> {
    return this.api
      .invoke('viewer:bytes:read', { path: this.state.path, offset, length })
      .then((result) => (result.ok ? result : null));
  }

  private onPageRead(result: PageRead | null): void {
    if (this.disposed) return;
    if (result === null) {
      this.showMissing();
      return;
    }
    if (result.size !== this.size || result.mtimeMs !== this.mtimeMs) this.showBar('changed');
  }

  /** Reads the range into the cache, then draws again. */
  private fetch(offset: number, length: number): void {
    if (this.missing) return;
    this.cache.load(offset, length).then(
      () => {
        if (!this.disposed && !this.missing) this.render();
      },
      (error: unknown) => {
        if (!this.disposed) {
          this.showNote(this.t('viewers:binary.loadFailed', { message: errorText(error) }));
        }
      },
    );
  }

  private showMissing(): void {
    this.missing = true;
    this.showNote(this.t('viewers:binary.missing', { name: baseName(this.state.path) }));
    this.showBar('deleted');
  }

  private onFileChanged(change: EventPayload<'file:changed'>): void {
    if (change.change === 'deleted') {
      this.showBar('deleted');
      return;
    }
    this.api.invoke('file:stat', { path: this.state.path }).then(
      (stat) => {
        if (this.disposed) return;
        if (stat === null || !stat.isFile) this.showBar('deleted');
        else if (stat.size !== this.size || stat.mtimeMs !== this.mtimeMs) this.showBar('changed');
      },
      (error: unknown) => console.error('Could not check a changed file:', error),
    );
  }

  private showBar(kind: 'changed' | 'deleted'): void {
    this.barText.textContent = this.t(
      kind === 'changed' ? 'viewers:binary.changed' : 'viewers:binary.deleted',
    );
    this.bar.hidden = false;
  }

  private async reload(): Promise<void> {
    this.bar.hidden = true;
    this.showNote('');
    this.cache.clear();
    this.missing = false;
    await this.load();
  }

  // ---- Moving the view ----

  private measure(): void {
    const height = this.viewport.clientHeight;
    this.visibleRows = height > 0 ? Math.max(1, Math.floor(height / ROW_PX)) : FALLBACK_ROWS;
    const probe = el('span', { class: 'kd-binary-probe' }, '0'.repeat(10));
    this.rowsEl.append(probe);
    const charPx = probe.getBoundingClientRect().width / 10;
    probe.remove();
    const width = this.viewport.clientWidth;
    if (charPx > 0 && width > 0) {
      const digits = offsetDigits(this.size ?? 0) + 3;
      const fit = Math.floor(width / charPx) - digits;
      this.columns = Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, fit));
    } else {
      this.columns = FALLBACK_COLUMNS;
    }
  }

  /** The top offset at the scroll bar's lowest position. */
  private maxTop(): number {
    const size = this.size ?? 0;
    return this.mode() === 'hex' ? hexMaxTop(size, this.visibleRows) : size;
  }

  private scrollRange(): number {
    return Math.max(0, this.spacerTrack() - this.viewport.clientHeight);
  }

  private spacerTrack(): number {
    const size = this.size ?? 0;
    const bytesPerRow =
      this.mode() === 'hex'
        ? ROW_BYTES
        : this.columns * (this.state.encoding.startsWith('utf-16') ? 2 : 1);
    return trackHeight(Math.ceil(size / bytesPerRow) * ROW_PX, this.viewport.clientHeight);
  }

  /** Sizes the scrolling content and puts the scroll bar where the top offset is. */
  private syncScrollBar(): void {
    const track = this.spacerTrack();
    const viewportPx = this.viewport.clientHeight;
    this.spacer.style.height = `${Math.max(0, track - viewportPx)}px`;
    this.rowsEl.style.height = viewportPx > 0 ? `${viewportPx}px` : '';
    const scrollTop = scrollTopFor(this.top, this.maxTop(), this.scrollRange());
    this.expectedScrollTop = scrollTop;
    this.viewport.scrollTop = scrollTop;
  }

  /**
   * Puts `offset` at the top. `snap` finds the row that holds it, and `rows`
   * moves `delta` rows from it. Text mode lays rows out around the offset,
   * since rows there have no fixed length.
   */
  private async moveTo(
    offset: number,
    how: 'snap' | 'rows',
    delta = 0,
    syncBar = true,
  ): Promise<void> {
    if (this.size === null) return;
    const seq = ++this.moveSeq;
    let top: number;
    if (this.mode() === 'hex') {
      const row = Math.floor(offset / ROW_BYTES) * ROW_BYTES + delta * ROW_BYTES;
      top = Math.max(0, Math.min(row, this.maxTop()));
    } else {
      top = await this.textTop(offset, how, delta);
      if (seq !== this.moveSeq || this.disposed) return;
    }
    this.top = top;
    if (syncBar) this.syncScrollBar();
    this.render();
    this.scheduleSave();
  }

  private async textTop(anchor: number, how: 'snap' | 'rows', delta: number): Promise<number> {
    const size = this.size ?? 0;
    const per = this.columns * maxCharBytes(this.state.encoding);
    const span = (Math.abs(delta) + this.visibleRows + 1) * per;
    const forward = how === 'rows' && delta >= 0;
    const start = forward ? anchor : Math.max(0, anchor - Math.min(TEXT_WINDOW_MAX, span));
    const end = Math.min(size, Math.max(anchor, start) + Math.min(TEXT_WINDOW_MAX, span));
    if (end <= start) return Math.min(anchor, size);
    try {
      await this.cache.load(start, end - start);
    } catch (error) {
      this.showNote(this.t('viewers:binary.loadFailed', { message: errorText(error) }));
      return this.top;
    }
    const { bytes } = this.cache.peek(start, end - start);
    const atEnd = start + bytes.length >= size;
    const rows = layoutText(bytes, start, {
      encoding: this.state.encoding,
      columns: this.columns,
      maxRows: Number.POSITIVE_INFINITY,
      atEnd,
    });
    return pickTopRow(rows, anchor, delta, this.visibleRows, atEnd)?.offset ?? anchor;
  }

  private onScroll(): void {
    const scrollTop = this.viewport.scrollTop;
    if (Math.abs(scrollTop - this.expectedScrollTop) <= 1) return;
    this.expectedScrollTop = scrollTop;
    const offset = offsetForScrollTop(scrollTop, this.maxTop(), this.scrollRange());
    void this.moveTo(offset, 'snap', 0, false);
  }

  private onWheel(event: WheelEvent): void {
    if (hasCommandKey(event) || event.deltaY === 0) return;
    event.preventDefault();
    const pixels =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * ROW_PX : event.deltaY;
    const rows = Math.sign(pixels) * Math.max(1, Math.round(Math.abs(pixels) / ROW_PX));
    void this.moveTo(this.top, 'rows', rows);
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.context.stateChanged();
    }, SAVE_MS);
  }

  // ---- Drawing ----

  private render(): void {
    if (this.disposed || this.size === null || this.missing) {
      this.updateStatus();
      return;
    }
    if (this.mode() === 'hex') this.renderHex();
    else this.renderText();
    this.updateStatus();
  }

  private renderHex(): void {
    const size = this.size ?? 0;
    const length = Math.min(this.visibleRows * ROW_BYTES, Math.max(0, size - this.top));
    const cached = this.cache.peek(this.top, length);
    if (!cached.complete) {
      this.fetch(this.top, length);
      return;
    }
    const digits = offsetDigits(size);
    const range = this.selectedRange();
    const cursor = this.cursorOffset();
    const rows: HTMLElement[] = [];
    for (let rowStart = 0; rowStart < cached.bytes.length; rowStart += ROW_BYTES) {
      const offset = this.top + rowStart;
      const hex = el('span', { class: 'kd-binary-hex' });
      const chars = el('span', { class: 'kd-binary-chars' });
      const end = Math.min(cached.bytes.length, rowStart + ROW_BYTES);
      for (let i = rowStart; i < end; i += 1) {
        const byte = cached.bytes[i]!;
        const at = this.top + i;
        hex.append(this.cell(hexByte(byte), at, 1, range, cursor));
        chars.append(this.cell(printable(byte), at, 1, range, cursor));
      }
      rows.push(
        el(
          'div',
          { class: 'kd-binary-row' },
          el('span', { class: 'kd-binary-offset' }, formatOffset(offset, digits)),
          hex,
          chars,
        ),
      );
    }
    this.rowsEl.replaceChildren(...rows);
  }

  private renderText(): void {
    const size = this.size ?? 0;
    const per = this.columns * maxCharBytes(this.state.encoding);
    const length = Math.min(
      (this.visibleRows + 1) * per,
      BYTES_READ_MAX,
      Math.max(0, size - this.top),
    );
    const cached = this.cache.peek(this.top, length);
    if (!cached.complete) {
      this.fetch(this.top, length);
      return;
    }
    this.textRows = layoutText(cached.bytes, this.top, {
      encoding: this.state.encoding,
      columns: this.columns,
      maxRows: this.visibleRows,
      atEnd: this.top + cached.bytes.length >= size,
    });
    const digits = offsetDigits(size);
    const range = this.selectedRange();
    const cursor = this.cursorOffset();
    this.rowsEl.replaceChildren(
      ...this.textRows.map((row) => {
        const line = el('span', { class: 'kd-binary-line' });
        for (const cell of row.cells) {
          line.append(this.cell(cell.text, cell.offset, cell.length, range, cursor));
        }
        return el(
          'div',
          { class: 'kd-binary-row' },
          el('span', { class: 'kd-binary-offset' }, formatOffset(row.offset, digits)),
          line,
        );
      }),
    );
  }

  private cell(
    text: string,
    offset: number,
    length: number,
    range: { start: number; end: number } | null,
    cursor: number | null,
  ): HTMLElement {
    const node = el('span', { 'data-o': String(offset), 'data-l': String(length) }, text);
    if (range !== null && offset < range.end && offset + length > range.start) {
      node.classList.add('kd-binary-selected');
    }
    if (cursor === offset && document.activeElement === this.viewport) {
      node.classList.add('kd-binary-cursor');
    }
    return node;
  }

  // ---- Mode and encoding ----

  private showModeButtons(): void {
    const mode = this.state.mode;
    this.modeButtons.hex.setAttribute('aria-pressed', String(mode === 'hex'));
    this.modeButtons.text.setAttribute('aria-pressed', String(mode === 'text'));
  }

  private async setMode(mode: BinaryMode): Promise<void> {
    if (this.state.mode === mode) return;
    this.state = { ...this.state, mode };
    this.showModeButtons();
    this.context.stateChanged();
    await this.moveTo(this.cursorOffset() ?? this.top, 'snap');
  }

  private async setEncoding(): Promise<void> {
    const parsed = binaryTextEncodingSchema.safeParse(this.encodingSelect.value);
    if (!parsed.success) return;
    this.state = { ...this.state, encoding: parsed.data };
    this.context.stateChanged();
    await this.moveTo(this.top, 'snap');
  }

  // ---- Selection and keyboard ----

  private cursorOffset(): number | null {
    return this.selection?.focus.offset ?? null;
  }

  private select(focus: Cell, extend: boolean): void {
    const anchor = extend && this.selection !== null ? this.selection.anchor : focus;
    this.selection = { anchor, focus };
  }

  private cellAt(target: EventTarget | null): Cell | null {
    const node = target instanceof Element ? target.closest('[data-o]') : null;
    if (node === null) return null;
    return {
      offset: Number(node.getAttribute('data-o')),
      length: Number(node.getAttribute('data-l')),
    };
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const cell = this.cellAt(event.target);
    if (cell === null) return;
    event.preventDefault();
    this.viewport.focus();
    this.select(cell, event.shiftKey);
    this.dragging = event.pointerId;
    this.rowsEl.setPointerCapture?.(event.pointerId);
    this.render();
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.dragging !== event.pointerId) return;
    const under =
      typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(event.clientX, event.clientY)
        : event.target;
    const cell = this.cellAt(under);
    if (cell === null || cell.offset === this.selection?.focus.offset) return;
    this.select(cell, true);
    this.render();
  }

  private endDrag(event: PointerEvent): void {
    if (this.dragging !== event.pointerId) return;
    this.dragging = null;
    this.rowsEl.releasePointerCapture?.(event.pointerId);
  }

  private onRootKeyDown(event: KeyboardEvent): void {
    if (!hasCommandKey(event) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 'f') {
      event.preventDefault();
      this.searchInput.focus();
      this.searchInput.select();
    } else if (key === 'g') {
      event.preventDefault();
      this.offsetInput.focus();
      this.offsetInput.select();
    } else if (key === 'c' && event.target === this.viewport) {
      event.preventDefault();
      void this.copy(this.mode());
    }
  }

  private onViewKeyDown(event: KeyboardEvent): void {
    if (event.target !== this.viewport || event.altKey || this.size === null) return;
    const extend = event.shiftKey;
    const command = hasCommandKey(event);
    switch (event.key) {
      case 'ArrowLeft':
        void this.moveCursor('left', extend);
        break;
      case 'ArrowRight':
        void this.moveCursor('right', extend);
        break;
      case 'ArrowUp':
        void this.moveCursor('up', extend);
        break;
      case 'ArrowDown':
        void this.moveCursor('down', extend);
        break;
      case 'PageUp':
        void this.moveCursor('pageUp', extend);
        break;
      case 'PageDown':
        void this.moveCursor('pageDown', extend);
        break;
      case 'Home':
        void this.moveCursor(command ? 'start' : 'rowStart', extend);
        break;
      case 'End':
        void this.moveCursor(command ? 'end' : 'rowEnd', extend);
        break;
      case 'Escape':
        if (this.selection === null) return;
        this.selection = null;
        this.render();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private async moveCursor(
    move:
      | 'left'
      | 'right'
      | 'up'
      | 'down'
      | 'pageUp'
      | 'pageDown'
      | 'rowStart'
      | 'rowEnd'
      | 'start'
      | 'end',
    extend: boolean,
  ): Promise<void> {
    const size = this.size ?? 0;
    if (size === 0) return;
    if (this.mode() === 'hex') {
      const at = this.cursorOffset() ?? this.top;
      const page = this.visibleRows * ROW_BYTES;
      const rowStart = at - (at % ROW_BYTES);
      const next = {
        left: at - 1,
        right: at + 1,
        up: at - ROW_BYTES,
        down: at + ROW_BYTES,
        pageUp: at - page,
        pageDown: at + page,
        rowStart,
        rowEnd: rowStart + ROW_BYTES - 1,
        start: 0,
        end: size - 1,
      }[move];
      const offset = Math.max(0, Math.min(size - 1, next));
      this.select({ offset, length: 1 }, extend);
      await this.revealHex(offset);
      return;
    }
    await this.moveTextCursor(move, extend);
  }

  private async revealHex(offset: number): Promise<void> {
    const row = offset - (offset % ROW_BYTES);
    const last = this.top + (this.visibleRows - 1) * ROW_BYTES;
    if (row < this.top) await this.moveTo(row, 'snap');
    else if (row > last) await this.moveTo(row - (this.visibleRows - 1) * ROW_BYTES, 'snap');
    else this.render();
  }

  /** Text mode moves over the rows on screen, scrolling a row or a page when it leaves them. */
  private async moveTextCursor(
    move:
      | 'left'
      | 'right'
      | 'up'
      | 'down'
      | 'pageUp'
      | 'pageDown'
      | 'rowStart'
      | 'rowEnd'
      | 'start'
      | 'end',
    extend: boolean,
  ): Promise<void> {
    const size = this.size ?? 0;
    if (move === 'start' || move === 'end') {
      await this.moveTo(move === 'start' ? 0 : size, 'snap');
      const rows = this.textRows;
      const row = move === 'start' ? rows[0] : rows[rows.length - 1];
      const cell = move === 'start' ? row?.cells[0] : row?.cells[row.cells.length - 1];
      if (cell !== undefined) this.select(cell, extend);
      this.render();
      return;
    }
    const { row, column } = this.textCursorPosition();
    let targetRow = row;
    let targetColumn = column;
    let scroll = 0;
    const rows = this.textRows;
    const rowLength = (index: number): number => rows[index]?.cells.length ?? 0;
    switch (move) {
      case 'left':
        if (column > 0) targetColumn = column - 1;
        else {
          targetRow = row - 1;
          targetColumn = Number.POSITIVE_INFINITY;
        }
        break;
      case 'right':
        if (column < rowLength(row) - 1) targetColumn = column + 1;
        else {
          targetRow = row + 1;
          targetColumn = 0;
        }
        break;
      case 'up':
        targetRow = row - 1;
        break;
      case 'down':
        targetRow = row + 1;
        break;
      case 'pageUp':
        scroll = -this.visibleRows;
        break;
      case 'pageDown':
        scroll = this.visibleRows;
        break;
      case 'rowStart':
        targetColumn = 0;
        break;
      case 'rowEnd':
        targetColumn = Number.POSITIVE_INFINITY;
        break;
    }
    if (targetRow < 0) {
      scroll = -1;
      targetRow = 0;
    } else if (targetRow >= rows.length) {
      scroll = 1;
      targetRow = rows.length - 1;
    }
    if (scroll !== 0) {
      await this.moveTo(this.top, 'rows', scroll);
      // A one-row step lands on the new edge row. A page keeps the row on screen.
      if (Math.abs(scroll) === 1) targetRow = scroll < 0 ? 0 : this.textRows.length - 1;
    }
    const target = this.textRows[Math.max(0, Math.min(this.textRows.length - 1, targetRow))];
    if (target === undefined) return;
    const cells = target.cells;
    const cell: Cell =
      cells.length === 0
        ? { offset: target.offset, length: 0 }
        : cells[Math.max(0, Math.min(cells.length - 1, targetColumn))]!;
    this.select(cell, extend);
    this.render();
  }

  private textCursorPosition(): { row: number; column: number } {
    const cursor = this.cursorOffset();
    if (cursor !== null) {
      for (let row = 0; row < this.textRows.length; row += 1) {
        const cells = this.textRows[row]!.cells;
        const column = cells.findIndex((cell) => cell.offset === cursor);
        if (column >= 0) return { row, column };
        if (cells.length === 0 && this.textRows[row]!.offset === cursor) return { row, column: 0 };
      }
    }
    return { row: 0, column: 0 };
  }

  // ---- Go to offset ----

  private goToTypedOffset(): void {
    const parsed = parseOffset(this.offsetInput.value);
    if (parsed === null) {
      this.showNote(this.t('viewers:binary.badOffset'));
      return;
    }
    void this.goTo(parsed);
  }

  /** Moves the cursor to `offset`, or to the last byte when it is past the end. */
  async goTo(offset: number): Promise<void> {
    const size = this.size ?? 0;
    if (size === 0) return;
    let target = offset;
    if (offset >= size) {
      target = size - 1;
      this.showNote(this.t('viewers:binary.pastEnd'));
    } else {
      this.showNote('');
    }
    this.select({ offset: target, length: 1 }, false);
    await this.revealOffset(target);
    this.viewport.focus();
  }

  /** Shows `offset`. When it is off screen, its row goes to the top, as after a jump. */
  private async revealOffset(offset: number): Promise<void> {
    let shown: boolean;
    if (this.mode() === 'hex') {
      shown = offset >= this.top && offset < this.top + this.visibleRows * ROW_BYTES;
    } else {
      const last = this.textRows[this.textRows.length - 1];
      shown = last !== undefined && offset >= this.top && offset < last.end;
    }
    if (!shown) await this.moveTo(offset, 'snap');
    else this.render();
  }

  // ---- Copy ----

  private async copy(as: BinaryMode): Promise<void> {
    const range = this.selectedRange();
    if (range === null || range.end <= range.start) {
      this.showNote(this.t('viewers:binary.copyNothing'));
      return;
    }
    const length = range.end - range.start;
    if (length > BINARY_COPY_MAX) {
      this.showNote(this.t('viewers:binary.copyTooLarge', { limit: formatBytes(BINARY_COPY_MAX) }));
      return;
    }
    try {
      const cached = this.cache.peek(range.start, length);
      let data: Uint8Array = cached.bytes;
      if (!cached.complete) {
        const result = await this.api.invoke('viewer:bytes:read', {
          path: this.state.path,
          offset: range.start,
          length,
        });
        if (!result.ok) {
          this.showMissing();
          return;
        }
        data = result.data;
      }
      const text =
        as === 'hex'
          ? Array.from(data, hexByte).join(' ')
          : new TextDecoder(this.state.encoding).decode(data);
      const write =
        this.deps.writeClipboard ??
        ((value: string) => this.api.invoke('clipboard:writeText', { text: value }));
      await write(text);
      this.showNote(this.t('viewers:binary.copied', { count: data.length }));
    } catch (error) {
      this.showNote(this.t('viewers:binary.copyFailed', { message: errorText(error) }));
    }
  }

  // ---- Search ----

  private startSearch(): void {
    const size = this.size;
    if (size === null || this.missing) return;
    const value = this.searchInput.value;
    let pattern: BinarySearchPattern;
    let length: number;
    if (this.searchKind.value === 'hex') {
      const bytes = parseHexBytes(value);
      if (bytes === null) {
        this.showNote(this.t('viewers:binary.badHex'));
        return;
      }
      pattern = { kind: 'hex', bytes };
      length = bytes.length;
    } else {
      if (value.length === 0) return;
      pattern = { kind: 'text', text: value, encoding: this.state.encoding };
      length = encodedLength(value, this.state.encoding);
    }
    if (length > BINARY_SEARCH_PATTERN_MAX) {
      this.showNote(this.t('viewers:binary.patternTooLong'));
      return;
    }
    const range = this.selectedRange();
    const from = range === null ? this.top : range.start + 1;
    this.stopSearch();
    const id = (this.deps.newId ?? (() => crypto.randomUUID()))();
    const off = this.api.on('viewer:bytes:search:event', (payload) => {
      if (payload.searchId === id) this.onSearchEvent(payload.event);
    });
    this.search = { id, length, off };
    this.cancelButton.hidden = false;
    this.showNote(this.t('viewers:binary.searching', { percent: 0 }));
    this.api
      .invoke('viewer:bytes:search:start', {
        searchId: id,
        tabId: this.context.tabId,
        path: this.state.path,
        from: Math.min(from, size),
        pattern,
      })
      .then(
        (response) => {
          if (response.ok || this.search?.id !== id) return;
          this.endSearch();
          this.showNote(
            this.t(
              response.reason === 'pattern-too-long'
                ? 'viewers:binary.patternTooLong'
                : 'viewers:binary.searchFailed',
            ),
          );
        },
        (error: unknown) => {
          if (this.search?.id !== id) return;
          this.endSearch();
          this.showNote(this.t('viewers:binary.loadFailed', { message: errorText(error) }));
        },
      );
  }

  private onSearchEvent(event: EventPayload<'viewer:bytes:search:event'>['event']): void {
    const search = this.search;
    if (search === null || this.disposed) return;
    switch (event.type) {
      case 'progress': {
        const percent = event.size === 0 ? 100 : Math.floor((event.scanned / event.size) * 100);
        this.showNote(this.t('viewers:binary.searching', { percent }));
        return;
      }
      case 'found':
        this.endSearch();
        if (event.offset === null) {
          this.showNote(this.t('viewers:binary.notFound'));
          return;
        }
        this.selection = {
          anchor: { offset: event.offset, length: 1 },
          focus: { offset: event.offset + search.length - 1, length: 1 },
        };
        this.showNote(
          this.t('viewers:binary.found', {
            offset: `0x${event.offset.toString(16).toUpperCase()}`,
          }),
        );
        void this.revealOffset(event.offset);
        return;
      case 'cancelled':
        this.endSearch();
        this.showNote(this.t('viewers:binary.searchCancelled'));
        return;
      case 'failed':
        this.endSearch();
        this.showNote(
          this.t(
            event.reason === 'pattern-too-long'
              ? 'viewers:binary.patternTooLong'
              : 'viewers:binary.searchFailed',
          ),
        );
    }
  }

  private cancelSearch(): void {
    const search = this.search;
    if (search === null) return;
    this.api
      .invoke('viewer:bytes:search:cancel', { searchId: search.id })
      .catch((error: unknown) => console.error('Could not cancel a search:', error));
  }

  /** Ends the running search in main and stops listening to it, as the tab goes away. */
  private stopSearch(): void {
    if (this.search === null) return;
    this.cancelSearch();
    this.endSearch();
  }

  private endSearch(): void {
    this.search?.off();
    this.search = null;
    this.cancelButton.hidden = true;
  }

  // ---- Status ----

  private showNote(text: string): void {
    this.note.textContent = text;
  }

  private updateStatus(): void {
    const services = this.context.services;
    const active = services.activeTab()?.tabId === this.context.tabId;
    if (!active || this.size === null) {
      services.setStatusItem(STATUS_ID, null);
      return;
    }
    const mode = this.t(this.mode() === 'hex' ? 'viewers:binary.hex' : 'viewers:binary.text');
    const size = formatBytes(this.size);
    const range = this.selectedRange();
    const hex = (offset: number): string => `0x${offset.toString(16).toUpperCase()}`;
    services.setStatusItem(
      STATUS_ID,
      range !== null && range.end - range.start > 1
        ? this.t('viewers:binary.statusSelection', {
            mode,
            count: range.end - range.start,
            offset: hex(range.start),
            size,
          })
        : this.t('viewers:binary.status', {
            mode,
            offset: hex(this.cursorOffset() ?? this.top),
            size,
          }),
    );
  }
}
