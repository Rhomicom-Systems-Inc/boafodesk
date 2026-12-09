import { openModal, type ModalHandle } from '@boafodesk/ui/modal';
import { button, el, uniqueId } from './dom';

export interface DialogOptions {
  readonly title: string;
  readonly paragraphs: readonly string[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  /** Which button gets focus first. Destructive questions focus cancel. */
  readonly focus: 'confirm' | 'cancel';
}

/**
 * Shows a modal dialog inside the tab. Resolves true on confirm and false on
 * cancel or Escape. Tab cycles inside the dialog, and focus returns to the
 * element that had it before.
 */
export function showDialog(container: HTMLElement, options: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const titleId = uniqueId('kd-speed-dialog-title');
    const bodyId = uniqueId('kd-speed-dialog-body');
    let handle: ModalHandle | null = null;
    let settled = false;
    const finish = (result: boolean): void => {
      if (settled) return;
      settled = true;
      handle?.close();
      resolve(result);
    };
    const confirm = button(
      options.confirmLabel,
      () => finish(true),
      'kd-btn-primary kd-speed-primary',
    );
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
      el('h3', { id: titleId, class: 'kd-dialog-title' }, options.title),
      el(
        'div',
        { id: bodyId, class: 'kd-dialog-body' },
        ...options.paragraphs.map((text) => el('p', {}, text)),
      ),
      el('div', { class: 'kd-dialog-actions' }, cancel, confirm),
    );
    handle = openModal({
      dialog,
      container,
      backdropClass: 'kd-speed-overlay',
      onEscape: () => finish(false),
      initialFocus: () => (options.focus === 'confirm' ? confirm : cancel),
    });
  });
}
