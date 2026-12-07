import { button, el, uniqueId } from './dom';

export interface DialogOptions {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  /** Which button gets focus first. Destructive questions focus cancel. */
  readonly focus: 'confirm' | 'cancel';
}

const FOCUSABLE = 'button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])';

/**
 * Shows a modal dialog inside the tab. Resolves true on confirm and false on
 * cancel or Escape. Tab cycles inside the dialog, and focus returns to the
 * element that had it before.
 */
export function showDialog(container: HTMLElement, options: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const titleId = uniqueId('kd-speed-dialog-title');
    const bodyId = uniqueId('kd-speed-dialog-body');
    const finish = (result: boolean): void => {
      overlay.remove();
      previous?.focus();
      resolve(result);
    };
    const confirm = button(options.confirmLabel, () => finish(true), 'kd-speed-primary');
    const cancel = button(options.cancelLabel, () => finish(false));
    const dialog = el(
      'div',
      {
        class: 'kd-speed-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        'aria-describedby': bodyId,
      },
      el('h3', { id: titleId }, options.title),
      el('div', { id: bodyId }, ...options.paragraphs.map((text) => el('p', {}, text))),
      el('div', { class: 'kd-speed-row kd-speed-dialog-actions' }, cancel, confirm),
    );
    const overlay = el('div', { class: 'kd-speed-overlay' }, dialog);
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    });
    container.append(overlay);
    (options.focus === 'confirm' ? confirm : cancel).focus();
  });
}
