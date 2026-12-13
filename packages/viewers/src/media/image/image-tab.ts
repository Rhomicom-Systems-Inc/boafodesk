import {
  localFileUrl,
  type BoafodeskApi,
  type EventPayload,
  type TabContext,
  type TabInstance,
  type TabKind,
  IMAGE_KIND_ID,
} from '@boafodesk/contracts';
import '@boafodesk/ui/primitives.css';
import { baseName, button, el, errorText, formatBytes, hasCommandKey } from '../dom';
import { boafodesk, watchFile } from '../file-watch';
import '../media.css';
import {
  createImageState,
  imageStateSchema,
  restoreImageState,
  type ImageState,
} from './image-state';
import { clampScale, fitScale, stepScale } from './zoom';

const STATUS_ID = 'viewers.image';
/** Scroll position goes to the session file this long after the user stops. */
const SCROLL_SAVE_MS = 400;
/** Past this scale, pixels are drawn as sharp squares instead of blurred. */
const PIXELATED_FROM = 3;

export interface ImageTabDeps {
  readonly api?: () => BoafodeskApi;
}

export function createImageTabKind(deps: ImageTabDeps = {}): TabKind<ImageState> {
  return {
    id: IMAGE_KIND_ID,
    titleKey: 'viewers:image.title',
    stateSchema: imageStateSchema,
    create: createImageState,
    restore: restoreImageState,
    render: (host, state, context) => new ImageTab(host, state, context, deps),
  };
}

/**
 * Shows one image from the `kd-file:` scheme, which only serves image types
 * inside granted paths and runs SVG with scripts off. Nothing here edits the
 * file, so the tab is never dirty.
 */
export class ImageTab implements TabInstance<ImageState> {
  private readonly root: HTMLElement;
  private readonly viewport: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly message: HTMLElement;
  private readonly zoomLabel: HTMLElement;
  private readonly modeButtons: { fit: HTMLButtonElement; actual: HTMLButtonElement };
  private readonly api: BoafodeskApi;
  private readonly t: TabContext['t'];
  private readonly cleanups: (() => void)[] = [];
  private state: ImageState;
  private image: HTMLImageElement | null = null;
  private fileSize: number | null = null;
  private loadSeq = 0;
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private pan: { x: number; y: number; left: number; top: number; pointerId: number } | null = null;
  /** Scroll to apply once the first image of this tab has laid out. */
  private pendingScroll: { left: number; top: number } | null = null;

  constructor(
    host: HTMLElement,
    state: ImageState,
    private readonly context: TabContext,
    deps: ImageTabDeps,
  ) {
    this.api = (deps.api ?? boafodesk)();
    this.t = context.t;
    this.state = { ...state };
    if (state.scrollLeft !== undefined || state.scrollTop !== undefined) {
      this.pendingScroll = { left: state.scrollLeft ?? 0, top: state.scrollTop ?? 0 };
    }
    context.setTitle(baseName(state.path));

    this.stage = el('div', { class: 'kd-image-stage' });
    this.message = el('p', { class: 'kd-media-message', role: 'status', hidden: '' });
    this.viewport = el(
      'div',
      {
        class: 'kd-image-viewport',
        tabindex: '0',
        role: 'group',
        'aria-label': this.t('viewers:image.viewLabel', { name: baseName(state.path) }),
      },
      this.stage,
      this.message,
    );
    this.zoomLabel = el('span', { class: 'kd-media-zoom', 'aria-live': 'polite' });
    this.modeButtons = {
      fit: button(this.t('viewers:image.fit'), () => this.setFit()),
      actual: button(this.t('viewers:image.actualSize'), () => this.setScale(1)),
    };
    const toolbar = el(
      'div',
      { class: 'kd-media-toolbar', role: 'toolbar', 'aria-label': this.t('viewers:image.toolbar') },
      this.modeButtons.fit,
      this.modeButtons.actual,
      button(this.t('viewers:image.zoomOut'), () => this.zoomStep(-1)),
      button(this.t('viewers:image.zoomIn'), () => this.zoomStep(1)),
      this.zoomLabel,
    );
    this.root = el('div', { class: 'kd-media kd-image' }, toolbar, this.viewport);
    host.append(this.root);

    this.root.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.viewport.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.viewport.addEventListener('scroll', () => this.onScroll());
    this.viewport.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.viewport.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.viewport.addEventListener('pointerup', (event) => this.endPan(event));
    this.viewport.addEventListener('pointercancel', (event) => this.endPan(event));
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.applyScale());
      observer.observe(this.viewport);
      this.cleanups.push(() => observer.disconnect());
    }
    this.cleanups.push(
      watchFile(this.api, state.path, (change) => this.onFileChanged(change)),
      context.services.onActiveTabChange(() => this.updateStatus()),
    );
    void this.load();
  }

  serialize(): ImageState {
    return {
      ...this.state,
      scrollLeft: Math.round(this.viewport.scrollLeft),
      scrollTop: Math.round(this.viewport.scrollTop),
    };
  }

  getPath(): string {
    return this.state.path;
  }

  focus(): void {
    this.viewport.focus();
  }

  layout(): void {
    this.applyScale();
  }

  dispose(): void {
    this.disposed = true;
    if (this.scrollTimer !== null) clearTimeout(this.scrollTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.context.services.setStatusItem(STATUS_ID, null);
    this.root.remove();
  }

  /** The scale the image is drawn at now: the fit scale in fit mode. */
  effectiveScale(): number {
    const image = this.image;
    if (image === null) return this.state.scale;
    if (this.state.mode === 'custom') return this.state.scale;
    return fitScale(
      { width: this.viewport.clientWidth, height: this.viewport.clientHeight },
      { width: image.naturalWidth, height: image.naturalHeight },
    );
  }

  // ---- Loading ----

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    let stat;
    try {
      stat = await this.api.invoke('file:stat', { path: this.state.path });
    } catch (error) {
      if (seq === this.loadSeq && !this.disposed)
        this.showMessage('viewers:image.loadFailed', error);
      return;
    }
    if (seq !== this.loadSeq || this.disposed) return;
    if (stat === null || !stat.isFile) {
      this.showMissing();
      return;
    }
    this.fileSize = stat.size;
    // A new element per load, so the old picture stays up until the new one is ready.
    const image = new Image();
    image.className = 'kd-image-picture';
    image.alt = baseName(this.state.path);
    image.draggable = false;
    image.addEventListener('load', () => {
      if (seq !== this.loadSeq || this.disposed) return;
      this.adopt(image);
    });
    image.addEventListener('error', () => {
      if (seq !== this.loadSeq || this.disposed) return;
      this.showMessage('viewers:image.drawFailed');
    });
    // The query changes with the file's modified time, so a rewritten file is fetched again.
    image.src = `${localFileUrl(this.state.path)}?v=${stat.mtimeMs}`;
  }

  private adopt(image: HTMLImageElement): void {
    this.image?.remove();
    this.image = image;
    this.stage.append(image);
    this.message.hidden = true;
    this.stage.hidden = false;
    this.applyScale();
    if (this.pendingScroll !== null) {
      this.viewport.scrollLeft = this.pendingScroll.left;
      this.viewport.scrollTop = this.pendingScroll.top;
      this.pendingScroll = null;
    }
    this.updateStatus();
  }

  private showMissing(): void {
    this.showMessage('viewers:image.missing', undefined, { name: baseName(this.state.path) });
  }

  private showMessage(key: string, error?: unknown, values: Record<string, string> = {}): void {
    this.image?.remove();
    this.image = null;
    this.stage.hidden = true;
    this.message.hidden = false;
    this.message.textContent =
      error === undefined
        ? this.t(key, values)
        : `${this.t(key, values)} ${errorText(error)}`.trim();
    this.updateStatus();
  }

  private onFileChanged(change: EventPayload<'file:changed'>): void {
    if (change.change === 'deleted') {
      this.loadSeq += 1;
      this.showMissing();
      return;
    }
    void this.load();
  }

  // ---- Zoom ----

  private setFit(): void {
    this.state = { ...this.state, mode: 'fit' };
    this.applyScale();
    this.context.stateChanged();
  }

  private setScale(scale: number, anchor?: { x: number; y: number }): void {
    const next = clampScale(scale);
    const before = this.captureAnchor(anchor);
    this.state = { ...this.state, mode: 'custom', scale: next };
    this.applyScale();
    this.restoreAnchor(before);
    this.context.stateChanged();
  }

  private zoomStep(direction: 1 | -1, anchor?: { x: number; y: number }): void {
    if (this.image === null) return;
    this.setScale(stepScale(this.effectiveScale(), direction), anchor);
  }

  private applyScale(): void {
    const image = this.image;
    if (image === null) {
      this.zoomLabel.textContent = '';
      return;
    }
    const scale = this.effectiveScale();
    this.stage.style.width = `${image.naturalWidth * scale}px`;
    this.stage.style.height = `${image.naturalHeight * scale}px`;
    image.classList.toggle('kd-image-pixelated', scale >= PIXELATED_FROM);
    this.zoomLabel.textContent = this.t('viewers:image.zoomLevel', {
      percent: Math.round(scale * 100),
    });
    this.modeButtons.fit.setAttribute('aria-pressed', String(this.state.mode === 'fit'));
    this.modeButtons.actual.setAttribute(
      'aria-pressed',
      String(this.state.mode === 'custom' && this.state.scale === 1),
    );
  }

  /** Where in the picture (as a fraction) the anchor point is, to keep it still while zooming. */
  private captureAnchor(anchor?: { x: number; y: number }): {
    fx: number;
    fy: number;
    ax: number;
    ay: number;
  } {
    const rect = this.viewport.getBoundingClientRect();
    const ax = anchor ? anchor.x - rect.left : this.viewport.clientWidth / 2;
    const ay = anchor ? anchor.y - rect.top : this.viewport.clientHeight / 2;
    const width = this.stage.offsetWidth || 1;
    const height = this.stage.offsetHeight || 1;
    return {
      fx: (this.viewport.scrollLeft + ax - this.stage.offsetLeft) / width,
      fy: (this.viewport.scrollTop + ay - this.stage.offsetTop) / height,
      ax,
      ay,
    };
  }

  private restoreAnchor(anchor: { fx: number; fy: number; ax: number; ay: number }): void {
    this.viewport.scrollLeft =
      anchor.fx * this.stage.offsetWidth + this.stage.offsetLeft - anchor.ax;
    this.viewport.scrollTop =
      anchor.fy * this.stage.offsetHeight + this.stage.offsetTop - anchor.ay;
  }

  // ---- Input ----

  private onKeyDown(event: KeyboardEvent): void {
    if (!hasCommandKey(event) || event.altKey) return;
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
        this.setFit();
        break;
      case '1':
        this.setScale(1);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private onWheel(event: WheelEvent): void {
    if (!hasCommandKey(event) || this.image === null) return;
    event.preventDefault();
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    const factor = Math.exp((-event.deltaY * lines) / 200);
    this.setScale(this.effectiveScale() * factor, { x: event.clientX, y: event.clientY });
  }

  private onScroll(): void {
    if (this.scrollTimer !== null) clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = null;
      this.context.stateChanged();
    }, SCROLL_SAVE_MS);
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || this.image === null) return;
    const scrollable =
      this.viewport.scrollWidth > this.viewport.clientWidth ||
      this.viewport.scrollHeight > this.viewport.clientHeight;
    if (!scrollable) return;
    this.pan = {
      x: event.clientX,
      y: event.clientY,
      left: this.viewport.scrollLeft,
      top: this.viewport.scrollTop,
      pointerId: event.pointerId,
    };
    this.viewport.setPointerCapture?.(event.pointerId);
    this.viewport.classList.add('kd-image-panning');
    this.viewport.focus();
    event.preventDefault();
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.pan === null || event.pointerId !== this.pan.pointerId) return;
    this.viewport.scrollLeft = this.pan.left - (event.clientX - this.pan.x);
    this.viewport.scrollTop = this.pan.top - (event.clientY - this.pan.y);
  }

  private endPan(event: PointerEvent): void {
    if (this.pan === null || event.pointerId !== this.pan.pointerId) return;
    this.viewport.releasePointerCapture?.(event.pointerId);
    this.pan = null;
    this.viewport.classList.remove('kd-image-panning');
  }

  // ---- Status bar ----

  private updateStatus(): void {
    const services = this.context.services;
    const active = services.activeTab()?.tabId === this.context.tabId;
    const image = this.image;
    if (!active || image === null) {
      services.setStatusItem(STATUS_ID, null);
      return;
    }
    const size = this.fileSize === null ? '' : formatBytes(this.fileSize);
    services.setStatusItem(
      STATUS_ID,
      this.t('viewers:image.status', {
        width: image.naturalWidth,
        height: image.naturalHeight,
        size,
      }),
    );
  }
}
