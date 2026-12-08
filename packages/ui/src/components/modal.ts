import './primitives.css';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export interface OpenModalOptions {
  /** Dialog element (`role="dialog"` or `role="alertdialog"`). */
  readonly dialog: HTMLElement;
  /** Mount host for the backdrop overlay. Defaults to `doc.body`. */
  readonly container?: HTMLElement;
  readonly doc?: Document;
  /** Extra CSS class name added to the backdrop alongside `.kd-dialog-backdrop`. */
  readonly backdropClass?: string;
  /** Returns the control to focus when the modal opens or is re-focused. */
  readonly initialFocus?: () => HTMLElement | null;
  /** Called when the user presses Escape and `isBusy()` is false. */
  readonly onEscape?: () => void;
  /** When true, Escape is ignored and focus stays trapped on the dialog surface. */
  readonly isBusy?: () => boolean;
  /** Prevents stacking a second modal with the same key on the same document. */
  readonly singletonKey?: string;
}

export interface ModalHandle {
  readonly backdrop: HTMLElement;
  readonly dialog: HTMLElement;
  readonly reused: boolean;
  close(): void;
  focus(): void;
}

interface ModalEntry {
  readonly key: string | undefined;
  readonly backdrop: HTMLElement;
  readonly focus: () => void;
}

const modalStacks = new WeakMap<Document, ModalEntry[]>();

function stackFor(doc: Document): ModalEntry[] {
  let stack = modalStacks.get(doc);
  if (!stack) {
    stack = [];
    modalStacks.set(doc, stack);
  }
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (!stack[i]?.backdrop.isConnected) stack.splice(i, 1);
  }
  return stack;
}

function topConnected(stack: ModalEntry[]): ModalEntry | undefined {
  while (stack.length > 0 && !stack[stack.length - 1]?.backdrop.isConnected) {
    stack.pop();
  }
  return stack[stack.length - 1];
}

/** Returns enabled, visible focusable controls inside `root`. */
export function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => !element.hasAttribute('disabled') && !element.closest('[hidden]'),
  );
}

/**
 * Mounts an accessible modal dialog inside a scrollable backdrop with a
 * document-level focus trap, Escape handling, busy-state focus preservation,
 * and safe focus restoration when closed.
 */
export function openModal(options: OpenModalOptions): ModalHandle {
  const doc = options.doc ?? options.container?.ownerDocument ?? document;
  const stack = stackFor(doc);

  if (options.singletonKey !== undefined) {
    const existing = stack.find(
      (entry) => entry.key === options.singletonKey && entry.backdrop.isConnected,
    );
    if (existing) {
      existing.focus();
      const existingDialog =
        existing.backdrop.querySelector<HTMLElement>('[aria-modal="true"]') ?? options.dialog;
      return {
        backdrop: existing.backdrop,
        dialog: existingDialog,
        reused: true,
        close: () => undefined,
        focus: existing.focus,
      };
    }
  }

  const { dialog } = options;
  dialog.classList.add('kd-dialog');
  if (!dialog.hasAttribute('aria-modal')) dialog.setAttribute('aria-modal', 'true');
  if (!dialog.hasAttribute('role')) dialog.setAttribute('role', 'dialog');
  if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;

  const backdrop = doc.createElement('div');
  backdrop.className = options.backdropClass
    ? `kd-dialog-backdrop ${options.backdropClass}`
    : 'kd-dialog-backdrop';
  backdrop.append(dialog);

  const previousFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;

  const focus = (): void => {
    const preferred = options.initialFocus?.() ?? null;
    if (preferred && !preferred.hasAttribute('disabled') && dialog.contains(preferred)) {
      preferred.focus();
      return;
    }
    const items = getFocusableElements(dialog);
    (items[0] ?? dialog).focus();
  };

  const entry: ModalEntry = {
    key: options.singletonKey,
    backdrop,
    focus,
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!backdrop.isConnected) {
      doc.removeEventListener('keydown', onKeyDown, true);
      return;
    }
    if (topConnected(stack) !== entry) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!options.isBusy?.()) options.onEscape?.();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = getFocusableElements(dialog);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const active = doc.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  const onBackdropMouseDown = (event: MouseEvent): void => {
    event.stopPropagation();
    if (event.target === backdrop) {
      event.preventDefault();
      focus();
    }
  };

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    doc.removeEventListener('keydown', onKeyDown, true);
    backdrop.removeEventListener('mousedown', onBackdropMouseDown);
    const idx = stack.indexOf(entry);
    if (idx !== -1) stack.splice(idx, 1);
    backdrop.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
  };

  stack.push(entry);
  doc.addEventListener('keydown', onKeyDown, true);
  backdrop.addEventListener('mousedown', onBackdropMouseDown);
  (options.container ?? doc.body).append(backdrop);
  focus();

  return { backdrop, dialog, reused: false, close, focus };
}
