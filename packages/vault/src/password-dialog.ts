import { userMessageOf } from '@boafodesk/contracts';
import { openModal, type ModalHandle } from '@boafodesk/ui/modal';
import './password-dialog.css';

export interface PasswordField {
  readonly id: string;
  readonly label: string;
  /** "new-password" for a password being set, "current-password" otherwise. */
  readonly autocomplete: 'new-password' | 'current-password';
}

export type PasswordValidationError =
  string | { readonly message: string; readonly fields?: readonly string[] };

export interface PasswordDialogOptions {
  readonly title: string;
  readonly description?: string;
  readonly fields: readonly PasswordField[];
  readonly submitLabel: string;
  readonly cancelLabel: string;
  readonly showPasswordLabel?: string;
  readonly hidePasswordLabel?: string;
  /** Checked before submit(). Returns the error to show, or null. */
  validate?(values: Readonly<Record<string, string>>): PasswordValidationError | null;
  /** Does the work. Returns an error to show and keep the dialog open, or null to close it. */
  submit(values: Readonly<Record<string, string>>): Promise<PasswordValidationError | null>;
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
  const showLabel = options.showPasswordLabel ?? 'Show';
  const hideLabel = options.hidePasswordLabel ?? 'Hide';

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
  const toggles: { toggle: HTMLButtonElement; input: HTMLInputElement; label: string }[] = [];
  for (const field of options.fields) {
    const fieldWrap = doc.createElement('div');
    fieldWrap.className = 'kd-vault-field kd-field';
    const label = doc.createElement('label');
    label.className = 'kd-vault-label';
    label.htmlFor = `${id}-${field.id}`;
    label.textContent = field.label;

    const row = doc.createElement('div');
    row.className = 'kd-vault-input-row';

    const input = doc.createElement('input');
    input.id = `${id}-${field.id}`;
    input.className = 'kd-vault-input';
    input.type = 'password';
    input.autocomplete = field.autocomplete;
    input.spellcheck = false;
    input.setAttribute('aria-describedby', error.id);

    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'kd-vault-button kd-vault-toggle';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.textContent = showLabel;
    toggle.setAttribute('aria-label', `${showLabel} ${field.label}`);
    toggle.addEventListener('click', () => {
      const revealed = input.type === 'password';
      input.type = revealed ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(revealed));
      toggle.textContent = revealed ? hideLabel : showLabel;
      toggle.setAttribute('aria-label', `${revealed ? hideLabel : showLabel} ${field.label}`);
    });

    inputs.set(field.id, input);
    toggles.push({ toggle, input, label: field.label });
    row.append(input, toggle);
    fieldWrap.append(label, row);
    form.append(fieldWrap);
  }
  form.append(error);

  const buttons = doc.createElement('div');
  buttons.className = 'kd-vault-buttons';
  const spinner = doc.createElement('span');
  spinner.className = 'kd-vault-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  spinner.hidden = true;
  const cancel = doc.createElement('button');
  cancel.type = 'button';
  cancel.className = 'kd-vault-button';
  cancel.textContent = options.cancelLabel;
  const submit = doc.createElement('button');
  submit.type = 'submit';
  submit.className = 'kd-vault-button kd-vault-primary';
  submit.textContent = options.submitLabel;
  buttons.append(spinner, cancel, submit);
  form.append(buttons);

  const values = (): Record<string, string> =>
    Object.fromEntries([...inputs].map(([fieldId, input]) => [fieldId, input.value]));

  const showError = (failure: PasswordValidationError | null): HTMLInputElement | null => {
    if (failure === null) {
      error.textContent = '';
      for (const input of inputs.values()) input.setAttribute('aria-invalid', 'false');
      return null;
    }
    const message = typeof failure === 'string' ? failure : failure.message;
    const invalidIds =
      typeof failure === 'string' || !failure.fields
        ? new Set(inputs.keys())
        : new Set(failure.fields);
    error.textContent = message;
    let firstInvalid: HTMLInputElement | null = null;
    for (const [fieldId, input] of inputs) {
      const invalid = invalidIds.has(fieldId);
      input.setAttribute('aria-invalid', invalid ? 'true' : 'false');
      if (invalid && !firstInvalid) firstInvalid = input;
    }
    return firstInvalid;
  };

  const setBusy = (busy: boolean): void => {
    form.setAttribute('aria-busy', busy ? 'true' : 'false');
    spinner.hidden = !busy;
    for (const element of [
      ...inputs.values(),
      ...toggles.map((entry) => entry.toggle),
      cancel,
      submit,
    ]) {
      element.disabled = busy;
    }
  };

  return new Promise<boolean>((resolve) => {
    let busy = false;
    let settled = false;
    let handle: ModalHandle | null = null;

    const close = (result: boolean): void => {
      if (settled) return;
      settled = true;
      for (const { toggle, input, label } of toggles) {
        input.value = '';
        input.type = 'password';
        toggle.setAttribute('aria-pressed', 'false');
        toggle.textContent = showLabel;
        toggle.setAttribute('aria-label', `${showLabel} ${label}`);
      }
      handle?.close();
      resolve(result);
    };

    cancel.addEventListener('click', () => {
      if (!busy) close(false);
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (busy) return;
      const current = values();
      const invalid = options.validate?.(current) ?? null;
      if (invalid !== null) {
        const target = showError(invalid);
        (target ?? inputs.values().next().value)?.focus();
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
            const target = showError(failure);
            (target ?? inputs.values().next().value)?.focus();
          }
        },
        (error: unknown) => {
          busy = false;
          setBusy(false);
          showError(userMessageOf(error) ?? options.failedMessage);
          inputs.values().next().value?.focus();
        },
      );
    });

    handle = openModal({
      dialog: form,
      container: doc.body,
      doc,
      backdropClass: 'kd-vault-backdrop',
      singletonKey: 'vault-password',
      isBusy: () => busy,
      onEscape: () => close(false),
      initialFocus: () => inputs.values().next().value ?? null,
    });

    if (handle.reused) {
      settled = true;
      resolve(false);
    }
  });
}
