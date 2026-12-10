import { openModal, type ModalHandle } from '@boafodesk/ui/modal';
import { button, el, uniqueId } from './dom';

export interface DialogOptions {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  /** Which button gets focus first. Destructive questions focus cancel. */
  readonly focus: 'confirm' | 'cancel';
  /** Adds a text field. The result is its value, or null on cancel. */
  readonly input?: { readonly label: string; readonly value: string; readonly maxLength?: number };
}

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
    const titleId = uniqueId('kd-netscan-dialog-title');
    const bodyId = uniqueId('kd-netscan-dialog-body');
    const inputId = uniqueId('kd-netscan-dialog-input');
    const text = options.input
      ? el('input', { type: 'text', id: inputId, class: 'kd-input kd-netscan-input' })
      : null;
    if (text && options.input) {
      text.value = options.input.value;
      if (options.input.maxLength !== undefined) text.maxLength = options.input.maxLength;
    }

    let handle: ModalHandle | null = null;
    let settled = false;
    const finish = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      handle?.close();
      if (!confirmed) resolve(null);
      else resolve(text ? text.value.trim() : true);
    };

    const confirm = button(
      options.confirmLabel,
      () => finish(true),
      'kd-btn-primary kd-netscan-primary',
    );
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
      el('h3', { id: titleId, class: 'kd-dialog-title' }, options.title),
      el(
        'div',
        { id: bodyId, class: 'kd-dialog-body' },
        ...options.paragraphs.map((line) => el('p', {}, line)),
      ),
      ...(text && options.input
        ? [
            el(
              'div',
              { class: 'kd-field kd-netscan-field' },
              el('label', { for: inputId }, options.input.label),
              text,
            ),
          ]
        : []),
      el('div', { class: 'kd-dialog-actions' }, cancel, confirm),
    );

    if (text) {
      text.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        finish(true);
      });
    }

    handle = openModal({
      dialog,
      container,
      backdropClass: 'kd-netscan-overlay',
      onEscape: () => finish(false),
      initialFocus: () => text ?? (options.focus === 'confirm' ? confirm : cancel),
    });
    text?.select();
  });
}
