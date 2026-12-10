// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { showPasswordDialog, type PasswordDialogOptions } from './password-dialog';

function options(overrides: Partial<PasswordDialogOptions> = {}): PasswordDialogOptions {
  return {
    title: 'Unlock',
    fields: [
      { id: 'password', label: 'Password', autocomplete: 'new-password' },
      { id: 'confirm', label: 'Confirm', autocomplete: 'new-password' },
    ],
    submitLabel: 'OK',
    cancelLabel: 'Cancel',
    failedMessage: 'Failed',
    submit: async () => null,
    ...overrides,
  };
}

function dialog(): HTMLFormElement {
  const form = document.querySelector<HTMLFormElement>('[role="dialog"]');
  if (!form) throw new Error('no dialog');
  return form;
}

function inputs(): HTMLInputElement[] {
  return [...dialog().querySelectorAll('input')];
}

function key(target: Element, keyName: string, shiftKey = false): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, shiftKey, bubbles: true }));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('showPasswordDialog', () => {
  it('builds a labelled modal form of password inputs and focuses the first', () => {
    void showPasswordDialog(options());
    const form = dialog();
    expect(form.getAttribute('aria-modal')).toBe('true');
    const title = document.getElementById(form.getAttribute('aria-labelledby') ?? '');
    expect(title?.textContent).toBe('Unlock');
    for (const input of inputs()) {
      expect(input.type).toBe('password');
      expect(document.querySelector(`label[for="${input.id}"]`)).not.toBeNull();
    }
    expect(document.activeElement).toBe(inputs()[0]);
  });

  it('closes on Escape, clears the inputs and resolves false', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const result = showPasswordDialog(options());
    const [first] = inputs();
    if (!first) throw new Error('no input');
    first.value = 'secret value';
    key(first, 'Escape');
    expect(await result).toBe(false);
    expect(first.value).toBe('');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('keeps Tab focus inside the dialog', () => {
    void showPasswordDialog(options());
    const buttons = [...dialog().querySelectorAll('button')];
    const last = buttons[buttons.length - 1];
    last?.focus();
    key(dialog(), 'Tab');
    expect(document.activeElement).toBe(inputs()[0]);
    key(dialog(), 'Tab', true);
    expect(document.activeElement).toBe(last);
  });

  it('shows the validation error and does not submit', () => {
    const submit = vi.fn(async () => null);
    void showPasswordDialog(options({ submit, validate: () => 'Too short' }));
    dialog().requestSubmit();
    expect(submit).not.toHaveBeenCalled();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Too short');
    expect(inputs()[0]?.getAttribute('aria-invalid')).toBe('true');
  });

  it('stays open with the error that submit returns, then closes on success', async () => {
    let attempt = 0;
    const submit = vi.fn(async (values: Readonly<Record<string, string>>) => {
      attempt++;
      return attempt === 1 ? `wrong ${values.password === 'a' ? '' : 'x'}`.trim() : null;
    });
    const result = showPasswordDialog(options({ submit }));
    const [first] = inputs();
    if (!first) throw new Error('no input');
    first.value = 'a';
    dialog().requestSubmit();
    await flush();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('wrong');
    dialog().requestSubmit();
    expect(await result).toBe(true);
    expect(submit).toHaveBeenLastCalledWith({ password: 'a', confirm: '' });
  });

  it('shows the fixed failure message when main hid the cause and restores focus to first input', async () => {
    void showPasswordDialog(
      options({ submit: () => Promise.reject(new Error('Request failed for vault:create')) }),
    );
    dialog().requestSubmit();
    await flush();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Failed');
    expect(document.activeElement).toBe(inputs()[0]);
  });

  it('shows a message main wrote for the user', async () => {
    void showPasswordDialog(
      options({
        submit: () =>
          Promise.reject(new Error('The file is not a Boafodesk secrets export')),
      }),
    );
    dialog().requestSubmit();
    await flush();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(
      'The file is not a Boafodesk secrets export',
    );
  });

  it('ignores Escape while submit is in flight and prevents stacking duplicate dialogs', async () => {
    let release: (value: string | null) => void = () => undefined;
    const result = showPasswordDialog(
      options({
        submit: () =>
          new Promise<string | null>((resolve) => {
            release = resolve;
          }),
      }),
    );

    const duplicate = await showPasswordDialog(options({ title: 'Second' }));
    expect(duplicate).toBe(false);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    dialog().requestSubmit();
    key(document.body, 'Escape');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    release(null);
    expect(await result).toBe(true);
  });

  it('toggles password visibility, disables toggles and shows spinner while busy, and resets type on close', async () => {
    let release: (value: string | null) => void = () => undefined;
    const result = showPasswordDialog(
      options({
        submit: () =>
          new Promise<string | null>((resolve) => {
            release = resolve;
          }),
      }),
    );

    const form = dialog();
    expect(form.querySelectorAll('.kd-vault-field.kd-field')).toHaveLength(2);
    const toggles = [...form.querySelectorAll<HTMLButtonElement>('.kd-vault-toggle')];
    expect(toggles).toHaveLength(2);
    const [firstInput, secondInput] = inputs();
    const [firstToggle] = toggles;
    if (!firstInput || !secondInput || !firstToggle) throw new Error('missing field controls');

    expect(firstToggle.getAttribute('aria-pressed')).toBe('false');
    firstToggle.click();
    expect(firstInput.type).toBe('text');
    expect(secondInput.type).toBe('password');
    expect(firstToggle.getAttribute('aria-pressed')).toBe('true');

    const spinner = form.querySelector<HTMLElement>('.kd-vault-spinner');
    expect(spinner?.hidden).toBe(true);

    form.requestSubmit();
    expect(spinner?.hidden).toBe(false);
    expect(firstToggle.disabled).toBe(true);

    release(null);
    expect(await result).toBe(true);
    expect(firstInput.type).toBe('password');
    expect(firstToggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('marks only the specified invalid fields when validate or submit returns field errors', async () => {
    void showPasswordDialog(
      options({
        validate: () => ({ message: 'Confirm mismatch', fields: ['confirm'] }),
      }),
    );
    dialog().requestSubmit();
    const [first, second] = inputs();
    expect(first?.getAttribute('aria-invalid')).toBe('false');
    expect(second?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(second);

    document.body.innerHTML = '';
    void showPasswordDialog(
      options({
        submit: async () => ({ message: 'Wrong first field', fields: ['password'] }),
      }),
    );
    dialog().requestSubmit();
    await flush();
    const [p, c] = inputs();
    expect(p?.getAttribute('aria-invalid')).toBe('true');
    expect(c?.getAttribute('aria-invalid')).toBe('false');
    expect(document.activeElement).toBe(p);
  });
});
