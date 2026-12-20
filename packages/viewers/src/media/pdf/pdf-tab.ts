import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import {
  isPageLocation,
  PDF_KIND_ID,
  type BoafodeskApi,
  type DocumentSymbol,
  type EventPayload,
  type RevealLocation,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import '@boafodesk/ui/primitives.css';
import { baseName, button, el, errorText, hasCommandKey, uniqueId, type Translate } from '../dom';
import { boafodesk, watchFile } from '../file-watch';
import '../media.css';
import {
  loadPdfjs,
  openPdf,
  type OpenedPdf,
  type PdfLoad,
  type PdfLoadMode,
  type Pdfjs,
} from './pdf-engine';
import { loadOutlineSymbols, resolveDestination } from './pdf-dest';
import type { FindMatch } from './pdf-find';
import { fitZoom, PageColumn, PAGE_GAP, POINTS_TO_CSS, type PageSize } from './pdf-layout';
import { PdfSearch } from './pdf-search';
import { PdfReadError } from './pdf-source';
import {
  createPdfState,
  pdfStateSchema,
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  restorePdfState,
  type PdfState,
} from './pdf-state';

/**
 * How the file reaches pdf.js. On a 1,000-page file both ways drew the first
 * page in about 200 ms and peaked within 1% of each other in memory, so the
 * choice rests on large files: reading by range never holds the whole file.
 */
export const PDF_LOAD_MODE: PdfLoadMode = 'range';

const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8] as const;
/** Canvas size limit in pixels. Beyond it a page is drawn at lower resolution. */
const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;
/** Most pages drawn at once, however small they are. */
const MAX_LIVE_PAGES = 24;
const SCROLL_SAVE_MS = 400;
const RERENDER_AFTER_ZOOM_MS = 120;
/** Pages let go of before the document is cleaned up, and the wait for a quiet moment. */
const CLEANUP_AFTER_RELEASES = 40;
const DOCUMENT_CLEANUP_DELAY_MS = 250;
/** How long a drawn page stays on screen before its text layer is built, so fast scrolling skips it. */
const TEXT_LAYER_DELAY_MS = 150;
const FILE_CHANGE_DEBOUNCE_MS = 300;
const PAGE_SIZE_BATCH = 24;
const FIND_HIGHLIGHT = 'kd-pdf-find';
const FIND_CURRENT = 'kd-pdf-find-current';
/** Reading again after a file changed while we read it. */
const MAX_CHANGED_RETRIES = 3;

export interface PdfTabDeps {
  readonly api?: () => BoafodeskApi;
  readonly loadLibrary?: () => Promise<Pdfjs>;
  readonly open?: typeof openPdf;
  readonly mode?: PdfLoadMode;
}

export function createPdfTabKind(deps: PdfTabDeps = {}): TabKind<PdfState> {
  return {
    id: PDF_KIND_ID,
    titleKey: 'viewers:pdf.title',
    stateSchema: pdfStateSchema,
    create: createPdfState,
    restore: restorePdfState,
    render: (host, state, context) => new PdfTab(host, state, context, deps),
  };
}

interface PageView {
  readonly index: number;
  readonly el: HTMLElement;
  canvas: HTMLCanvasElement | null;
  /** The canvas being drawn, not yet shown. Freed on release, so a cancelled draw holds no memory. */
  pending: HTMLCanvasElement | null;
  textLayer: TextLayer | null;
  textContainer: HTMLElement | null;
  /** Kept so it can be cleaned up on release without asking the worker for it again. */
  page: PDFPageProxy | null;
  renderTask: RenderTask | null;
  /** Bumped whenever the page is released, so work that finished late knows to stop. */
  token: number;
  live: boolean;
  drawing: boolean;
  /** The zoom the page was last drawn at. */
  drawnZoom: number;
}

type Phase = 'loading' | 'password' | 'ready' | 'error';

/**
 * Shows a PDF with pdf.js. Pages are drawn on canvases only while they are
 * near the window, with a text layer on top for selecting and finding, and
 * links laid over them. Scripts, launch actions and form logic in the file
 * never run. See pdf-engine.ts for how the document is opened.
 */
export class PdfTab implements TabInstance<PdfState> {
  private readonly root: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly pagesEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly pageInput: HTMLInputElement;
  private readonly pageCount: HTMLElement;
  private readonly zoomLabel: HTMLElement;
  private readonly findBar: HTMLElement;
  private readonly findInput: HTMLInputElement;
  private readonly findCase: HTMLInputElement;
  private readonly findStatus: HTMLElement;
  private readonly api: BoafodeskApi;
  private readonly t: Translate;
  private readonly cleanups: (() => void)[] = [];
  private state: PdfState;
  private phase: Phase = 'loading';
  /** Whether the workbench gave this tab the focus, which it can do before the file has loaded. */
  private focusGiven = false;
  private lib: Pdfjs | null = null;
  private load: PdfLoad | null = null;
  private doc: PDFDocumentProxy | null = null;
  private fileSize = 0;
  private column: PageColumn | null = null;
  private pages: PageView[] = [];
  private firstPageSize: PageSize | null = null;
  private lastFitWidth = 0;
  private symbols: readonly DocumentSymbol[] = [];
  private loadSeq = 0;
  private changedRetries = 0;
  private disposed = false;
  private frame = 0;
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;
  private zoomTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private releasedSinceCleanup = 0;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private answerPassword: ((password: string | null) => void) | null = null;
  private search: PdfSearch | null = null;
  private matches: readonly FindMatch[] = [];
  private currentMatch = -1;
  private searchRun = 0;

  constructor(
    host: HTMLElement,
    state: PdfState,
    private readonly context: TabContext,
    private readonly deps: PdfTabDeps,
  ) {
    this.api = (deps.api ?? boafodesk)();
    this.t = context.t;
    this.state = { ...state };
    context.setTitle(baseName(state.path));

    this.pagesEl = el('div', { class: 'kd-pdf-pages' });
    this.statusEl = el('div', { class: 'kd-media-message', role: 'status' });
    this.scroller = el(
      'div',
      {
        class: 'kd-pdf-scroller',
        tabindex: '0',
        role: 'group',
        'aria-label': this.t('viewers:pdf.viewLabel', { name: baseName(state.path) }),
      },
      this.pagesEl,
    );

    const pageInputId = uniqueId('kd-pdf-page');
    this.pageInput = el('input', {
      id: pageInputId,
      class: 'kd-input kd-pdf-page-input',
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'off',
      'aria-label': this.t('viewers:pdf.pageInput'),
    });
    this.pageCount = el('span', { class: 'kd-media-zoom' });
    this.zoomLabel = el('span', { class: 'kd-media-zoom', 'aria-live': 'polite' });
    this.toolbar = el(
      'div',
      {
        class: 'kd-media-toolbar',
        role: 'toolbar',
        'aria-label': this.t('viewers:pdf.toolbar'),
        hidden: '',
      },
      this.pageInput,
      this.pageCount,
      button(this.t('viewers:pdf.zoomOut'), () => this.zoomStep(-1)),
      button(this.t('viewers:pdf.zoomIn'), () => this.zoomStep(1)),
      button(this.t('viewers:pdf.fitWidth'), () => this.setZoomMode('fit-width')),
      button(this.t('viewers:pdf.fitPage'), () => this.setZoomMode('fit-page')),
      this.zoomLabel,
      button(this.t('viewers:pdf.find'), () => this.openFind()),
    );

    const findId = uniqueId('kd-pdf-find');
    this.findInput = el('input', {
      id: findId,
      class: 'kd-input kd-pdf-find-input',
      type: 'search',
      autocomplete: 'off',
      'aria-label': this.t('viewers:pdf.findLabel'),
    });
    const caseId = uniqueId('kd-pdf-case');
    this.findCase = el('input', { id: caseId, type: 'checkbox', class: 'kd-checkbox' });
    this.findStatus = el('span', { class: 'kd-media-zoom', role: 'status' });
    this.findBar = el(
      'div',
      { class: 'kd-media-toolbar kd-pdf-findbar', role: 'search', hidden: '' },
      this.findInput,
      button(this.t('viewers:pdf.findPrevious'), () => this.stepMatch(-1)),
      button(this.t('viewers:pdf.findNext'), () => this.stepMatch(1)),
      el(
        'label',
        { class: 'kd-media-check', for: caseId },
        this.findCase,
        this.t('viewers:pdf.findCaseSensitive'),
      ),
      this.findStatus,
      button(this.t('viewers:pdf.findClose'), () => this.closeFind()),
    );

    this.root = el(
      'div',
      { class: 'kd-media kd-pdf' },
      this.toolbar,
      this.findBar,
      this.statusEl,
      this.scroller,
    );
    host.append(this.root);

    this.root.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.scroller.addEventListener('scroll', () => this.onScroll());
    this.scroller.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.pageInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.goToTypedPage();
    });
    this.pageInput.addEventListener('blur', () => this.showCurrentPage());
    this.findInput.addEventListener('input', () => this.startSearch());
    this.findCase.addEventListener('change', () => this.startSearch());
    this.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.stepMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeFind();
      }
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.onResize());
      observer.observe(this.scroller);
      this.cleanups.push(() => observer.disconnect());
    }
    this.cleanups.push(watchFile(this.api, state.path, (change) => this.onFileChanged(change)));
    this.showStatus('viewers:pdf.loading');
    void this.open();
  }

  // ---- TabInstance ----

  serialize(): PdfState {
    const column = this.column;
    if (this.phase !== 'ready' || column === null) return { ...this.state };
    const anchor = column.anchorAt(this.scroller.scrollTop);
    return {
      ...this.state,
      page: anchor.index + 1,
      top: Math.round(anchor.fraction * 1000) / 1000,
    };
  }

  getPath(): string {
    return this.state.path;
  }

  getSymbols(): readonly DocumentSymbol[] {
    return this.symbols;
  }

  reveal(location: RevealLocation): void {
    if (!isPageLocation(location)) return;
    this.goToPage(location.page, location.top ?? 0);
  }

  focus(): void {
    this.focusGiven = true;
    if (this.phase === 'password') this.statusEl.querySelector('input')?.focus();
    else this.scroller.focus();
  }

  layout(): void {
    this.onResize();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    for (const timer of [this.scrollTimer, this.zoomTimer, this.reloadTimer, this.cleanupTimer]) {
      if (timer !== null) clearTimeout(timer);
    }
    this.answerPassword?.(null);
    this.search?.cancel();
    this.clearHighlights();
    this.teardownDocument();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.root.remove();
  }

  // ---- Loading ----

  private async open(): Promise<void> {
    const seq = ++this.loadSeq;
    this.phase = 'loading';
    this.showStatus('viewers:pdf.loading');
    let load: PdfLoad;
    try {
      const lib = await (this.deps.loadLibrary ?? loadPdfjs)();
      if (seq !== this.loadSeq || this.disposed) return;
      this.lib = lib;
      load = (this.deps.open ?? openPdf)({
        lib,
        api: () => this.api,
        path: this.state.path,
        mode: this.deps.mode ?? PDF_LOAD_MODE,
        askPassword: (request) => this.askPassword(request.reason === 'incorrect'),
        onReadFailure: (error) => {
          if (seq === this.loadSeq && !this.disposed) this.handleFailure(error);
        },
      });
    } catch (error) {
      if (seq === this.loadSeq && !this.disposed) this.handleFailure(error);
      return;
    }
    this.load = load;
    let opened: OpenedPdf;
    try {
      opened = await load.promise;
    } catch (error) {
      if (seq !== this.loadSeq || this.disposed) return;
      this.handleFailure(error);
      return;
    }
    if (seq !== this.loadSeq || this.disposed) {
      void load.destroy();
      return;
    }
    try {
      await this.show(opened, seq);
    } catch (error) {
      if (seq === this.loadSeq && !this.disposed) this.handleFailure(error);
    }
  }

  private async show(opened: OpenedPdf, seq: number): Promise<void> {
    const doc = opened.doc;
    this.doc = doc;
    this.fileSize = opened.size;
    const first = await doc.getPage(1);
    if (seq !== this.loadSeq || this.disposed) return;
    const size = this.pageSizeOf(first);
    this.firstPageSize = size;
    this.changedRetries = 0;
    this.phase = 'ready';
    this.statusEl.hidden = true;
    this.toolbar.hidden = false;
    this.scroller.hidden = false;
    this.pageCount.textContent = this.t('viewers:pdf.pageOf', { count: doc.numPages });
    this.pagesEl.replaceChildren();
    this.column = new PageColumn(doc.numPages, size);
    this.pages = Array.from({ length: doc.numPages }, (_, index) => {
      const pageEl = el('div', {
        class: 'kd-pdf-page',
        role: 'region',
        'aria-label': this.t('viewers:pdf.pageLabel', { page: index + 1 }),
        'data-page': String(index + 1),
        'data-state': 'idle',
      });
      this.pagesEl.append(pageEl);
      return {
        index,
        el: pageEl,
        canvas: null,
        pending: null,
        textLayer: null,
        textContainer: null,
        page: null,
        renderTask: null,
        token: 0,
        live: false,
        drawing: false,
        drawnZoom: 0,
      };
    });
    this.search = new PdfSearch(doc);
    this.applyZoomFromState();
    const page = Math.min(this.state.page, doc.numPages);
    this.scroller.scrollTop = this.column.scrollFor(page - 1, this.state.top);
    this.updateVisible();
    this.showCurrentPage();
    void this.loadOutline(doc, seq);
    void this.scanPageSizes(doc, seq);
    if (this.findBar.hidden === false && this.findInput.value !== '') this.startSearch();
  }

  private pageSizeOf(page: PDFPageProxy): PageSize {
    const viewport = page.getViewport({ scale: POINTS_TO_CSS });
    return { width: viewport.width, height: viewport.height };
  }

  private async loadOutline(doc: PDFDocumentProxy, seq: number): Promise<void> {
    try {
      const symbols = await loadOutlineSymbols(
        doc as unknown as Parameters<typeof loadOutlineSymbols>[0],
        doc.numPages,
        this.t('viewers:pdf.outlineEntryUntitled'),
      );
      if (seq !== this.loadSeq || this.disposed) return;
      this.symbols = symbols;
      this.context.symbolsChanged();
    } catch (error) {
      if (seq !== this.loadSeq || this.disposed) return;
      console.error('Could not read the outline of a PDF:', error);
    }
  }

  /**
   * Learns the real size of every page in the background, a few at a time, so
   * the column of placeholders matches the pages. A page that differs from the
   * first one moves the pages below it, so the top of the window is kept still.
   */
  private async scanPageSizes(doc: PDFDocumentProxy, seq: number): Promise<void> {
    const column = this.column;
    if (column === null) return;
    for (let start = 1; start < doc.numPages; start += PAGE_SIZE_BATCH) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (seq !== this.loadSeq || this.disposed) return;
      const end = Math.min(doc.numPages, start + PAGE_SIZE_BATCH);
      const numbers: number[] = [];
      for (let n = start; n < end; n += 1) numbers.push(n + 1);
      let pages: PDFPageProxy[];
      try {
        pages = await Promise.all(numbers.map((n) => doc.getPage(n)));
      } catch (error) {
        // A damaged page does not stop the others. It fails again when drawn, with a message.
        if (seq !== this.loadSeq || this.disposed) return;
        console.error('Could not read page sizes of a PDF:', error);
        continue;
      }
      if (seq !== this.loadSeq || this.disposed) return;
      const updates = new Map<number, PageSize>();
      pages.forEach((page, i) => {
        const size = this.pageSizeOf(page);
        const current = column.size(numbers[i]! - 1);
        if (size.width !== current.width || size.height !== current.height) {
          updates.set(numbers[i]! - 1, size);
        }
      });
      if (updates.size > 0) this.relayout(() => column.setSizes(updates));
    }
  }

  private handleFailure(error: unknown): void {
    void this.load?.destroy();
    this.load = null;
    this.doc = null;
    if (error instanceof PdfReadError && error.reason === 'changed') {
      if (this.changedRetries < MAX_CHANGED_RETRIES) {
        this.changedRetries += 1;
        void this.reopen(250);
        return;
      }
      this.showError('viewers:pdf.changedWhileReading');
      return;
    }
    if (error instanceof PdfReadError) {
      const keys = {
        missing: 'viewers:pdf.missing',
        'too-large': 'viewers:pdf.tooLarge',
        'not-pdf': 'viewers:pdf.notPdf',
        changed: 'viewers:pdf.changedWhileReading',
      } as const;
      this.showError(keys[error.reason], { name: baseName(this.state.path) });
      return;
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'InvalidPDFException') {
      this.showError('viewers:pdf.damaged');
      return;
    }
    if (name === 'MissingPDFException') {
      this.showError('viewers:pdf.missing', { name: baseName(this.state.path) });
      return;
    }
    this.showError('viewers:pdf.loadFailed', { message: errorText(error) });
  }

  private async reopen(delayMs = 0): Promise<void> {
    this.state = this.serialize();
    this.loadSeq += 1;
    this.answerPassword?.(null);
    this.search?.cancel();
    this.teardownDocument();
    if (delayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    if (this.disposed) return;
    await this.open();
  }

  private teardownDocument(): void {
    cancelAnimationFrame(this.frame);
    for (const view of this.pages) this.releasePage(view);
    this.pages = [];
    this.column = null;
    this.matches = [];
    this.currentMatch = -1;
    this.pagesEl.replaceChildren();
    const load = this.load;
    this.load = null;
    this.doc = null;
    if (load) void load.destroy();
  }

  private onFileChanged(change: EventPayload<'file:changed'>): void {
    if (this.reloadTimer !== null) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(
      () => {
        this.reloadTimer = null;
        if (this.disposed) return;
        this.changedRetries = 0;
        void this.reopen();
      },
      change.change === 'deleted' ? 0 : FILE_CHANGE_DEBOUNCE_MS,
    );
  }

  // ---- Messages and the password prompt ----

  private showStatus(key: string, values?: Record<string, string | number>): void {
    this.statusEl.hidden = false;
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.textContent = this.t(key, values);
    this.toolbar.hidden = true;
    this.scroller.hidden = true;
  }

  private showError(key: string, values?: Record<string, string | number>): void {
    this.phase = 'error';
    this.statusEl.hidden = false;
    this.statusEl.setAttribute('role', 'alert');
    this.statusEl.textContent = this.t(key, values);
    this.toolbar.hidden = true;
    this.findBar.hidden = true;
    this.scroller.hidden = true;
  }

  /** Shows the password form and resolves with the answer. The password stays in the form's field. */
  private askPassword(incorrect: boolean): Promise<string | null> {
    this.phase = 'password';
    this.toolbar.hidden = true;
    this.scroller.hidden = true;
    this.statusEl.hidden = false;
    this.statusEl.setAttribute('role', 'group');
    const id = uniqueId('kd-pdf-password');
    const input = el('input', {
      id,
      type: 'password',
      class: 'kd-input',
      autocomplete: 'off',
      'aria-required': 'true',
    });
    const form = el(
      'form',
      { class: 'kd-pdf-password', 'aria-labelledby': `${id}-title`, novalidate: '' },
      el('h2', { id: `${id}-title` }, this.t('viewers:pdf.passwordTitle')),
      ...(incorrect
        ? [el('p', { class: 'kd-media-error', role: 'alert' }, this.t('viewers:pdf.passwordWrong'))]
        : []),
      el('label', { for: id }, this.t('viewers:pdf.password')),
      input,
      el(
        'button',
        { type: 'submit', class: 'kd-btn kd-btn-primary' },
        this.t('viewers:pdf.passwordSubmit'),
      ),
    );
    const takeFocus = this.focusGiven || this.statusEl.contains(document.activeElement);
    this.statusEl.replaceChildren(form);
    if (takeFocus) input.focus();
    return new Promise<string | null>((resolve) => {
      this.answerPassword = resolve;
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (input.value === '') return;
        const password = input.value;
        input.value = '';
        this.answerPassword = null;
        this.showStatus('viewers:pdf.loading');
        resolve(password);
      });
    });
  }

  // ---- Zoom ----

  private cssScale(): number {
    return (this.column?.zoom ?? 1) * POINTS_TO_CSS;
  }

  private currentZoom(): number {
    return this.column?.zoom ?? this.state.zoom;
  }

  private applyZoomFromState(): void {
    if (this.state.zoomMode === 'custom') this.setColumnZoom(this.state.zoom);
    else this.setColumnZoom(this.fitZoomFor(this.state.zoomMode));
  }

  private fitZoomFor(mode: 'fit-width' | 'fit-page'): number {
    const size = this.firstPageSize;
    if (size === null) return 1;
    // The reference is the first page, so the zoom does not change as the user moves down.
    const zoom = fitZoom(
      mode,
      { width: this.scroller.clientWidth, height: this.scroller.clientHeight },
      size,
    );
    return Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom));
  }

  private setColumnZoom(zoom: number): void {
    const column = this.column;
    if (column === null) return;
    this.lastFitWidth = this.scroller.clientWidth;
    this.relayout(() => column.setZoom(zoom));
    this.state = { ...this.state, zoom: Math.round(zoom * 1000) / 1000 };
    this.zoomLabel.textContent = this.t('viewers:pdf.zoomLevel', {
      percent: Math.round(zoom * 100),
    });
    this.scheduleRedraw();
  }

  private setZoomMode(mode: 'fit-width' | 'fit-page'): void {
    if (this.column === null) return;
    this.state = { ...this.state, zoomMode: mode };
    this.setColumnZoom(this.fitZoomFor(mode));
    this.context.stateChanged();
  }

  private setCustomZoom(zoom: number): void {
    if (this.column === null) return;
    const clamped = Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom));
    this.state = { ...this.state, zoomMode: 'custom' };
    this.setColumnZoom(clamped);
    this.context.stateChanged();
  }

  private zoomStep(direction: 1 | -1): void {
    const current = this.currentZoom();
    const epsilon = 1e-3;
    const next =
      direction === 1
        ? (ZOOM_STEPS.find((step) => step > current + epsilon) ?? PDF_MAX_ZOOM)
        : ([...ZOOM_STEPS].reverse().find((step) => step < current - epsilon) ?? PDF_MIN_ZOOM);
    this.setCustomZoom(next);
  }

  /**
   * Runs a change to the column (zoom or page sizes), then resizes every page
   * placeholder and puts the top of the window back on the same spot.
   */
  private relayout(change: () => void): void {
    const column = this.column;
    if (column === null) return;
    const anchor = column.anchorAt(this.scroller.scrollTop);
    change();
    const scale = this.cssScale();
    for (const view of this.pages) {
      view.el.style.width = `${column.scaledWidth(view.index)}px`;
      view.el.style.height = `${column.scaledHeight(view.index)}px`;
      view.el.style.setProperty('--total-scale-factor', String(scale));
    }
    this.pagesEl.style.height = `${column.height}px`;
    this.pagesEl.style.minWidth = `${column.widest() + 2 * PAGE_GAP}px`;
    this.scroller.scrollTop = column.scrollFor(anchor.index, anchor.fraction);
  }

  private onResize(): void {
    if (this.phase !== 'ready') return;
    const width = this.scroller.clientWidth;
    if (this.state.zoomMode !== 'custom' && Math.abs(width - this.lastFitWidth) >= 1) {
      this.setColumnZoom(this.fitZoomFor(this.state.zoomMode));
      this.context.stateChanged();
    }
    this.scheduleVisible();
  }

  // ---- Scrolling and drawing ----

  private onScroll(): void {
    this.scheduleVisible();
    if (this.scrollTimer !== null) clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = null;
      this.context.stateChanged();
    }, SCROLL_SAVE_MS);
  }

  private scheduleVisible(): void {
    if (this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.updateVisible();
    });
  }

  /** After a zoom, pages are drawn again once the zoom settles. */
  private scheduleRedraw(): void {
    if (this.zoomTimer !== null) clearTimeout(this.zoomTimer);
    this.zoomTimer = setTimeout(() => {
      this.zoomTimer = null;
      this.updateVisible();
    }, RERENDER_AFTER_ZOOM_MS);
  }

  private updateVisible(): void {
    const column = this.column;
    if (this.phase !== 'ready' || column === null) return;
    const top = this.scroller.scrollTop;
    const height = this.scroller.clientHeight;
    const near = column.visibleRange(top - height, top + 2 * height);
    const keep = column.visibleRange(top - 2 * height, top + 3 * height);
    for (const view of this.pages) {
      if (view.live && (view.index < keep.first || view.index > keep.last)) this.releasePage(view);
    }
    const last = Math.min(near.last, near.first + MAX_LIVE_PAGES - 1);
    // Pages in the window first, then the ones around it.
    const visible = column.visibleRange(top, top + height);
    const order: number[] = [];
    for (let i = visible.first; i <= Math.min(visible.last, last); i += 1) order.push(i);
    for (let i = near.first; i <= last; i += 1)
      if (i < visible.first || i > visible.last) order.push(i);
    const zoom = column.zoom;
    for (const index of order) {
      const view = this.pages[index];
      if (!view) continue;
      if (!view.live) void this.drawPage(view);
      else if (!view.drawing && view.drawnZoom !== zoom) void this.drawPage(view);
    }
    this.showCurrentPage();
  }

  private releasePage(view: PageView): void {
    view.token += 1;
    view.renderTask?.cancel();
    view.renderTask = null;
    view.textLayer?.cancel();
    view.textLayer = null;
    view.textContainer = null;
    // Setting the size to zero frees a canvas's memory right away.
    freeCanvas(view.pending);
    view.pending = null;
    freeCanvas(view.canvas);
    view.canvas = null;
    view.el.replaceChildren();
    view.el.dataset['state'] = 'idle';
    view.live = false;
    view.drawing = false;
    if (view.page !== null) {
      view.page.cleanup();
      view.page = null;
      this.releasedSinceCleanup += 1;
      this.scheduleDocumentCleanup();
    }
  }

  /**
   * The worker keeps what it parsed for every page it has served. Scrolling
   * through a long file would grow it without bound, so once enough pages
   * have been let go the document is cleaned up, but only while nothing is
   * being drawn, because cleaning up under a running render breaks it.
   */
  private scheduleDocumentCleanup(): void {
    if (this.cleanupTimer !== null || this.releasedSinceCleanup < CLEANUP_AFTER_RELEASES) return;
    this.cleanupTimer = setTimeout(() => {
      this.cleanupTimer = null;
      const doc = this.doc;
      if (doc === null || this.disposed) return;
      if (this.pages.some((view) => view.drawing)) {
        this.scheduleDocumentCleanup();
        return;
      }
      this.releasedSinceCleanup = 0;
      doc.cleanup(true).catch((error: unknown) => {
        console.error('Could not clean up the document:', error);
      });
    }, DOCUMENT_CLEANUP_DELAY_MS);
  }

  private async drawPage(view: PageView): Promise<void> {
    const doc = this.doc;
    const lib = this.lib;
    const column = this.column;
    if (doc === null || lib === null || column === null) return;
    view.live = true;
    view.drawing = true;
    const token = view.token;
    const stale = (): boolean => view.token !== token || this.disposed;
    const zoom = column.zoom;
    view.el.dataset['state'] = 'drawing';
    try {
      const page = await doc.getPage(view.index + 1);
      if (stale()) return;
      view.page = page;
      const viewport = page.getViewport({ scale: zoom * POINTS_TO_CSS });
      const canvas = document.createElement('canvas');
      canvas.className = 'kd-pdf-canvas';
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)),
      );
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      freeCanvas(view.pending);
      view.pending = canvas;
      const task = page.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        // Annotations and form fields are painted onto the page and cannot be edited.
        annotationMode: lib.AnnotationMode.ENABLE,
      });
      view.renderTask?.cancel();
      view.renderTask = task;
      await task.promise;
      if (stale()) return;
      view.renderTask = null;
      view.pending = null;

      const textContainer = el('div', { class: 'kd-pdf-text' });
      const links = el('div', { class: 'kd-pdf-links' });
      view.el.replaceChildren(canvas, textContainer, links);
      if (view.canvas !== canvas) freeCanvas(view.canvas);
      view.canvas = canvas;
      view.textContainer = textContainer;
      view.drawnZoom = zoom;
      view.el.dataset['state'] = 'rendered';
      view.drawing = false;

      await new Promise((resolve) => setTimeout(resolve, TEXT_LAYER_DELAY_MS));
      if (stale()) return;
      const textLayer = new lib.TextLayer({
        textContentSource: page.streamTextContent(),
        container: textContainer,
        viewport,
      });
      view.textLayer = textLayer;
      textLayer
        .render()
        .then(() => {
          if (!stale()) this.onTextLayerReady(view);
        })
        .catch((error: unknown) => {
          if (!stale()) console.error('Could not build the text layer of a page:', error);
        });
      void this.addLinks(page, view, links, token);
    } catch (error) {
      if (stale()) return;
      view.drawing = false;
      freeCanvas(view.pending);
      view.pending = null;
      if (error instanceof Error && error.name === 'RenderingCancelledException') return;
      view.renderTask = null;
      view.el.dataset['state'] = 'error';
      view.el.replaceChildren(
        el('p', { class: 'kd-media-error' }, this.t('viewers:pdf.pageFailed')),
      );
    }
  }

  private async addLinks(
    page: PDFPageProxy,
    view: PageView,
    container: HTMLElement,
    token: number,
  ): Promise<void> {
    const doc = this.doc;
    if (doc === null) return;
    let annotations: Awaited<ReturnType<PDFPageProxy['getAnnotations']>>;
    try {
      annotations = await page.getAnnotations({ intent: 'display' });
    } catch (error) {
      if (view.token === token) console.error('Could not read the links of a page:', error);
      return;
    }
    if (view.token !== token || this.disposed) return;
    const base = page.getViewport({ scale: 1 });
    for (const annotation of annotations) {
      if (annotation.subtype !== 'Link' || !Array.isArray(annotation.rect)) continue;
      const [rx1, ry1, rx2, ry2] = annotation.rect as number[];
      if (rx1 === undefined || ry1 === undefined || rx2 === undefined || ry2 === undefined)
        continue;
      const [x1, y1] = base.convertToViewportPoint(rx1, ry1) as [number, number];
      const [x2, y2] = base.convertToViewportPoint(rx2, ry2) as [number, number];
      const link = el('a', { class: 'kd-pdf-link' });
      link.style.left = `${(Math.min(x1, x2) / base.width) * 100}%`;
      link.style.top = `${(Math.min(y1, y2) / base.height) * 100}%`;
      link.style.width = `${(Math.abs(x2 - x1) / base.width) * 100}%`;
      link.style.height = `${(Math.abs(y2 - y1) / base.height) * 100}%`;

      const url = typeof annotation.url === 'string' ? annotation.url : null;
      if (url !== null) {
        if (!/^(https?:|mailto:)/i.test(url)) continue;
        link.setAttribute('href', url);
        link.setAttribute('aria-label', url);
        link.addEventListener('click', (event) => {
          event.preventDefault();
          // The app's window.open handler passes the address to the system browser after its own checks.
          window.open(url);
        });
        container.append(link);
      } else if (annotation.dest) {
        let location: Awaited<ReturnType<typeof resolveDestination>>;
        try {
          location = await resolveDestination(
            doc as unknown as Parameters<typeof resolveDestination>[0],
            annotation.dest as string | readonly unknown[],
            doc.numPages,
          );
        } catch {
          // A destination pdf.js cannot read is left out, so the link is simply not there.
          continue;
        }
        if (view.token !== token) return;
        if (location === null) continue;
        const target = location;
        link.setAttribute('href', `#page-${target.page}`);
        link.setAttribute('aria-label', this.t('viewers:pdf.pageLabel', { page: target.page }));
        link.addEventListener('click', (event) => {
          event.preventDefault();
          this.goToPage(target.page, target.top ?? 0);
        });
        container.append(link);
      }
    }
  }

  // ---- Pages ----

  private showCurrentPage(): void {
    const column = this.column;
    if (column === null || this.phase !== 'ready') return;
    if (document.activeElement !== this.pageInput) {
      // The browser rounds scroll positions, so a page just scrolled to can sit a pixel above its own top.
      const index = column.anchorAt(this.scroller.scrollTop + 1).index;
      this.pageInput.value = String(index + 1);
    }
  }

  private goToPage(page: number, top = 0): void {
    const column = this.column;
    if (column === null || this.phase !== 'ready') return;
    const index = Math.min(column.count, Math.max(1, Math.trunc(page))) - 1;
    this.scroller.scrollTop = column.scrollFor(index, top);
    this.updateVisible();
    this.context.stateChanged();
  }

  private goToTypedPage(): void {
    const page = Number.parseInt(this.pageInput.value.trim(), 10);
    if (Number.isFinite(page)) this.goToPage(page);
    this.scroller.focus();
  }

  // ---- Keyboard and wheel ----

  private onKeyDown(event: KeyboardEvent): void {
    if (!hasCommandKey(event) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'f' && !event.shiftKey) {
      if (this.phase !== 'ready') return;
      event.preventDefault();
      this.openFind();
      return;
    }
    if (this.phase !== 'ready') return;
    switch (event.key) {
      case '+':
      case '=':
        this.zoomStep(1);
        break;
      case '-':
      case '_':
        this.zoomStep(-1);
        break;
      case '0':
        this.setZoomMode('fit-width');
        break;
      case '1':
        this.setCustomZoom(1);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private onWheel(event: WheelEvent): void {
    if (!hasCommandKey(event) || this.phase !== 'ready') return;
    event.preventDefault();
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    this.setCustomZoom(this.currentZoom() * Math.exp((-event.deltaY * lines) / 300));
  }

  // ---- Find in the document ----

  private openFind(): void {
    if (this.phase !== 'ready') return;
    this.findBar.hidden = false;
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value !== '' && this.matches.length === 0) this.startSearch();
  }

  private closeFind(): void {
    this.findBar.hidden = true;
    this.search?.cancel();
    this.searchRun += 1;
    this.matches = [];
    this.currentMatch = -1;
    this.clearHighlights();
    this.scroller.focus();
  }

  private startSearch(): void {
    const search = this.search;
    if (search === null) return;
    const query = this.findInput.value;
    const run = ++this.searchRun;
    this.matches = [];
    this.currentMatch = -1;
    this.clearHighlights();
    if (query.trim() === '') {
      search.cancel();
      this.findStatus.textContent = '';
      return;
    }
    this.findStatus.textContent = '...';
    const startPage = this.column?.anchorAt(this.scroller.scrollTop).index ?? 0;
    void search
      .run(query, this.findCase.checked, (matches, scanned) => {
        if (run !== this.searchRun) return;
        this.matches = matches;
        if (this.currentMatch === -1) {
          const index = matches.findIndex((match) => match.page >= startPage);
          if (index >= 0) this.selectMatch(index);
        }
        this.updateFindStatus(scanned < (this.doc?.numPages ?? 0));
      })
      .then((matches) => {
        if (matches === null || run !== this.searchRun) return;
        this.matches = matches;
        if (this.currentMatch === -1 && matches.length > 0) this.selectMatch(0);
        this.updateFindStatus(false);
      })
      .catch((error: unknown) => {
        if (run !== this.searchRun) return;
        this.findStatus.textContent = errorText(error);
      });
  }

  private updateFindStatus(scanning: boolean): void {
    if (this.matches.length === 0) {
      this.findStatus.textContent = scanning ? '...' : this.t('viewers:pdf.findNone');
      return;
    }
    this.findStatus.textContent = this.t('viewers:pdf.findCount', {
      current: this.currentMatch + 1,
      total: this.matches.length,
    });
  }

  private stepMatch(direction: 1 | -1): void {
    const count = this.matches.length;
    if (count === 0) return;
    const next = (this.currentMatch + direction + count) % count;
    this.selectMatch(next);
    this.updateFindStatus(false);
  }

  private selectMatch(index: number): void {
    const match = this.matches[index];
    if (match === undefined) return;
    this.currentMatch = index;
    const column = this.column;
    if (column === null) return;
    const view = this.pages[match.page];
    // A page far from the window is brought near first. The text layer then reports in and the match scrolls into view.
    const near = view !== undefined && view.live && view.textLayer !== null;
    if (!near) this.scroller.scrollTop = column.scrollFor(match.page, 0);
    this.updateVisible();
    this.paintHighlights();
    this.updateFindStatus(false);
  }

  /** A page's text layer is ready: paint the matches on it and scroll to the current one. */
  private onTextLayerReady(view: PageView): void {
    if (this.matches.length === 0) return;
    this.paintHighlights();
    const current = this.matches[this.currentMatch];
    if (current !== undefined && current.page === view.index)
      this.scrollMatchIntoView(view, current);
  }

  private rangeOf(match: FindMatch): Range | null {
    const view = this.pages[match.page];
    const layer = view?.textLayer;
    if (!view || !layer) return null;
    const startDiv = layer.textDivs[match.start.run]?.firstChild;
    const endDiv = layer.textDivs[match.end.run]?.firstChild;
    if (!startDiv || !endDiv) return null;
    try {
      const range = document.createRange();
      range.setStart(startDiv, match.start.offset);
      range.setEnd(endDiv, match.end.offset);
      return range;
    } catch {
      // Text that pdf.js lays out differently from how it was counted: the match is not painted.
      return null;
    }
  }

  private paintHighlights(): void {
    const highlights = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
    if (highlights === undefined) return;
    const all: Range[] = [];
    const current: Range[] = [];
    this.matches.forEach((match, index) => {
      const range = this.rangeOf(match);
      if (range === null) return;
      (index === this.currentMatch ? current : all).push(range);
    });
    highlights.set(FIND_HIGHLIGHT, new Highlight(...all));
    highlights.set(FIND_CURRENT, new Highlight(...current));
    const match = this.matches[this.currentMatch];
    const view = match === undefined ? undefined : this.pages[match.page];
    if (match !== undefined && view !== undefined && current.length > 0) {
      this.scrollMatchIntoView(view, match);
    }
  }

  private scrollMatchIntoView(view: PageView, match: FindMatch): void {
    const div = view.textLayer?.textDivs[match.start.run];
    if (!div) return;
    const box = div.getBoundingClientRect();
    const frame = this.scroller.getBoundingClientRect();
    const margin = frame.height / 4;
    if (box.top < frame.top + margin || box.bottom > frame.bottom - margin) {
      this.scroller.scrollTop += box.top - frame.top - frame.height / 3;
    }
  }

  private clearHighlights(): void {
    if (typeof CSS === 'undefined' || CSS.highlights === undefined) return;
    CSS.highlights.delete(FIND_HIGHLIGHT);
    CSS.highlights.delete(FIND_CURRENT);
  }
}

function freeCanvas(canvas: HTMLCanvasElement | null): void {
  if (canvas === null) return;
  canvas.width = 0;
  canvas.height = 0;
}
