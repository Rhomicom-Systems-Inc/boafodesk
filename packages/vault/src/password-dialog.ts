import './password-dialog.css';

export interface PasswordField {
  readonly id: string;
  readonly label: string;
  /** "new-password" for a password being set, "current-password" otherwise. */
  readonly autocomplete: 'new-password' | 'current-password';
}

export interface PasswordDialogOptions {
  readonly title: string;
  readonly description?: string;
  readonly fields: readonly PasswordField[];
  readonly submitLabel: string;
  readonly cancelLabel: string;
  /** Checked before submit(). Returns the error to show, or null. */
  validate?(values: Readonly<Record<string, string>>): string | null;
  /** Does the work. Returns an error to show and keep the dialog open, or null to close it. */
  submit(values: Readonly<Record<string, string>>): Promise<string | null>;
  /** Shown if submit() throws. */
  readonly failedMessage: string;
}

let nextDialogId = 0;

/**
 * A modal form for entering passwords. Focus stays inside it, Escape closes
 * it, and every input is cleared when it closes. Resolves true if submit()
 * succeeded, false if the user cancelled.
 */
export function showPasswordDialog(
  options: PasswordDialogOptions,
  doc: Document = document,
): Promise<boolean> {
  const id = `kd-vault-dialog-${nextDialogId++}`;
  const previousFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;

  const backdrop = doc.createElement('div');
  backdrop.className = 'kd-vault-backdrop';

  const form = doc.createElement('form');
  form.className = 'kd-vault-dialog';
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-modal', 'true');
  form.setAttribute('aria-labelledby', `${id}-title`);
  form.noValidate = true;

  const title = doc.createElement('h2');
  title.id = `${id}-title`;
  title.className = 'kd-vault-title';
  title.textContent = options.title;
  form.append(title);

  if (options.description !== undefined) {
    const description = doc.createElement('p');
    description.id = `${id}-description`;
    description.className = 'kd-vault-description';
    description.textContent = options.description;
    form.setAttribute('aria-describedby', description.id);
    form.append(description);
  }

  const error = doc.createElement('p');
  error.id = `${id}-error`;
  error.className = 'kd-vault-error';
  error.setAttribute('role', 'alert');

  const inputs = new Map<string, HTMLInputElement>();
  for (const field of options.fields) {
    const label = doc.createElement('label');
    label.className = 'kd-vault-label';
    label.htmlFor = `${id}-${field.id}`;
    label.textContent = field.label;
    const input = doc.createElement('input');
    input.id = `${id}-${field.id}`;
    input.className = 'kd-vault-input';
    input.type = 'password';
    input.autocomplete = field.autocomplete;
    input.spellcheck = false;
    input.setAttribute('aria-describedby', error.id);
    inputs.set(field.id, input);
    form.append(label, input);
  }
  form.append(error);

  const buttons = doc.createElement('div');
  buttons.className = 'kd-vault-buttons';
  const cancel = doc.createElement('button');
  cancel.type = 'button';
  cancel.className = 'kd-vault-button';
  cancel.textContent = options.cancelLabel;
  const submit = doc.createElement('button');
  submit.type = 'submit';
  submit.className = 'kd-vault-button kd-vault-primary';
  submit.textContent = options.submitLabel;
  buttons.append(cancel, submit);
  form.append(buttons);
  backdrop.append(form);

  const focusable = (): HTMLElement[] =>
    [...inputs.values(), cancel, submit].filter((element) => !element.disabled);

  const values = (): Record<string, string> =>
    Object.fromEntries([...inputs].map(([fieldId, input]) => [fieldId, input.value]));

  const showError = (message: string | null): void => {
    error.textContent = message ?? '';
    for (const input of inputs.values()) {
      input.setAttribute('aria-invalid', message === null ? 'false' : 'true');
    }
  };

  const setBusy = (busy: boolean): void => {
    form.setAttribute('aria-busy', busy ? 'true' : 'false');
    for (const element of [...inputs.values(), cancel, submit]) element.disabled = busy;
  };

  return new Promise<boolean>((resolve) => {
    let busy = false;

    const close = (result: boolean): void => {
      for (const input of inputs.values()) input.value = '';
      backdrop.remove();
      previousFocus?.focus();
      resolve(result);
    };

    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) close(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const active = doc.activeElement;
      if (event.shiftKey && (active === first || !form.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !form.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    });

    // Clicks on the backdrop must not reach the page behind the dialog.
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) {
        event.preventDefault();
        focusable()[0]?.focus();
      }
    });

    cancel.addEventListener('click', () => {
      if (!busy) close(false);
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy) return;
      const current = values();
      const invalid = options.validate?.(current) ?? null;
      if (invalid !== null) {
        showError(invalid);
        return;
      }
      busy = true;
      setBusy(true);
      showError(null);
      options.submit(current).then(
        (failure) => {
          busy = false;
          setBusy(false);
          if (failure === null) {
            close(true);
          } else {
            showError(failure);
            inputs.values().next().value?.focus();
          }
        },
        () => {
          busy = false;
          setBusy(false);
          showError(options.failedMessage);
        },
      );
    });

    doc.body.append(backdrop);
    inputs.values().next().value?.focus();
  });
}
