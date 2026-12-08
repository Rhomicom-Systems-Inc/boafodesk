// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFocusableElements, openModal } from './modal';

afterEach(() => {
  document.body.innerHTML = '';
});

function buildDialog(buttonCount = 2): {
  dialog: HTMLElement;
  buttons: HTMLButtonElement[];
} {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  const buttons: HTMLButtonElement[] = [];
  for (let i = 0; i < buttonCount; i += 1) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `Btn ${i}`;
    dialog.append(button);
    buttons.push(button);
  }
  return { dialog, buttons };
}

describe('openModal', () => {
  it('mounts dialog inside a scrollable backdrop, sets aria-modal, and focuses initial element', () => {
    const { dialog, buttons } = buildDialog(2);
    const handle = openModal({
      dialog,
      initialFocus: () => buttons[1] ?? null,
    });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(handle.backdrop.classList.contains('kd-dialog-backdrop')).toBe(true);
    expect(dialog.classList.contains('kd-dialog')).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);
    handle.close();
  });

  it('handles Escape at document level even after clicking the backdrop', () => {
    const onEscape = vi.fn();
    const { dialog } = buildDialog(2);
    const handle = openModal({ dialog, onEscape });

    handle.backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onEscape).toHaveBeenCalledTimes(1);

    handle.close();
  });

  it('traps Tab and Shift+Tab inside the dialog and holds focus when busy', () => {
    let busy = false;
    const onEscape = vi.fn();
    const { dialog, buttons } = buildDialog(2);
    const handle = openModal({ dialog, isBusy: () => busy, onEscape });

    const [first, last] = buttons;
    last?.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(first);

    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(last);

    busy = true;
    for (const btn of buttons) btn.disabled = true;
    expect(getFocusableElements(dialog)).toEqual([]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onEscape).not.toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(dialog);

    handle.close();
  });

  it('restores focus on close only when the previous element is connected', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();

    const first = openModal({ dialog: buildDialog(1).dialog });
    opener.remove();
    first.close();
    expect(document.activeElement).not.toBe(opener);

    const liveOpener = document.createElement('button');
    document.body.append(liveOpener);
    liveOpener.focus();
    const second = openModal({ dialog: buildDialog(1).dialog });
    second.close();
    expect(document.activeElement).toBe(liveOpener);
  });

  it('prevents stacking duplicate modals sharing the same singletonKey', () => {
    const d1 = buildDialog(1);
    const d2 = buildDialog(1);
    const first = openModal({ dialog: d1.dialog, singletonKey: 'vault-unlock' });
    const second = openModal({ dialog: d2.dialog, singletonKey: 'vault-unlock' });

    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(document.querySelectorAll('.kd-dialog-backdrop')).toHaveLength(1);
    first.close();
    expect(document.querySelectorAll('.kd-dialog-backdrop')).toHaveLength(0);
  });
});
