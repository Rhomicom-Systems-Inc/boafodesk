import { button, el, uniqueId } from './dom';

export interface DialogOptions {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  /** Which button gets focus first. Destructive questions focus cancel. */
  readonly focus: 'confirm' | 'cancel';
  /** Adds a text field. The result is its value, or null on cancel. */
  readonly input?: { readonly label: string; readonly value: string };
}

const FOCUSABLE = 'button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])';

/**
 * Shows a modal dialog inside the tab. Resolves with the text field's value
 * (or true when there is no field) on confirm, and null on cancel or Escape.
 * Tab cycles inside the dialog, and focus returns to the element that had it
 * before.
 */
export function showDialog(
  container: HTMLElement,
  options: DialogOptions,
): Promise<string | boolean | null> {
  return new Promise((resolve) => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const titleId = uniqueId('kd-netscan-dialog-title');
    const bodyId = uniqueId('kd-netscan-dialog-body');
    const inputId = uniqueId('kd-netscan-dialog-input');
    const text = options.input
      ? el('input', { type: 'text', id: inputId, class: 'kd-netscan-input' })
      : null;
    if (text && options.input) text.value = options.input.value;
    const finish = (confirmed: boolean): void => {
      overlay.remove();
      previous?.focus();
      if (!confirmed) resolve(null);
      else resolve(text ? text.value.trim() : true);
    };
    const confirm = button(options.confirmLabel, () => finish(true), 'kd-netscan-primary');
    const cancel = button(options.cancelLabel, () => finish(false));
    const dialog = el(
      'div',
      {
        class: 'kd-netscan-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        'aria-describedby': bodyId,
      },
      el('h3', { id: titleId }, options.title),
      el('div', { id: bodyId }, ...options.paragraphs.map((line) => el('p', {}, line))),
      ...(text && options.input
        ? [
            el(
              'div',
              { class: 'kd-netscan-field' },
              el('label', { for: inputId }, options.input.label),
              text,
            ),
          ]
        : []),
      el('div', { class: 'kd-netscan-row kd-netscan-dialog-actions' }, cancel, confirm),
    );
    const overlay = el('div', { class: 'kd-netscan-overlay' }, dialog);
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
        return;
      }
      if (event.key === 'Enter' && text && event.target === text) {
        event.preventDefault();
        finish(true);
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
    if (text) {
      text.focus();
      text.select();
    } else {
      (options.focus === 'confirm' ? confirm : cancel).focus();
    }
  });
}
