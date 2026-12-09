import { forwardSpecSchema, type ForwardSpec } from '@boafodesk/contracts';
import { el, uniqueId, type Translate } from './dom';

export interface ForwardInput {
  type: ForwardSpec['type'];
  bindHost: string;
  bindPort: string;
  destHost: string;
  destPort: string;
}

export type ForwardParseResult =
  | { readonly ok: true; readonly spec: ForwardSpec }
  | { readonly ok: false; readonly errorKey: string };

function portNumber(text: string, allowZero: boolean): number | null {
  if (!/^\d{1,5}$/.test(text.trim())) return null;
  const port = Number(text.trim());
  if (port > 65535 || (port === 0 && !allowZero)) return null;
  return port;
}

/** Checks what the user typed in the forward form. The error is a translation key. */
export function parseForwardInput(input: ForwardInput): ForwardParseResult {
  const bindHost = input.bindHost.trim() || '127.0.0.1';
  const bindPort = portNumber(input.bindPort, true);
  if (bindPort === null) return { ok: false, errorKey: 'forwardBadBindPort' };
  let candidate: unknown;
  if (input.type === 'dynamic') {
    candidate = { type: 'dynamic', bindHost, bindPort };
  } else {
    const destHost = input.destHost.trim();
    if (destHost === '') return { ok: false, errorKey: 'forwardBadDestHost' };
    const destPort = portNumber(input.destPort, false);
    if (destPort === null) return { ok: false, errorKey: 'forwardBadDestPort' };
    candidate = { type: input.type, bindHost, bindPort, destHost, destPort };
  }
  const parsed = forwardSpecSchema.safeParse(candidate);
  return parsed.success
    ? { ok: true, spec: parsed.data }
    : { ok: false, errorKey: 'forwardInvalid' };
}

/** One line that describes a forward, e.g. "Local 127.0.0.1:8080 to db:5432". */
export function describeForward(spec: ForwardSpec, t: Translate): string {
  const bind = `${spec.bindHost}:${spec.bindPort === 0 ? t('forwardAnyPort') : spec.bindPort}`;
  switch (spec.type) {
    case 'local':
      return t('forwardLocal', { bind, dest: `${spec.destHost}:${spec.destPort}` });
    case 'remote':
      return t('forwardRemote', { bind, dest: `${spec.destHost}:${spec.destPort}` });
    case 'dynamic':
      return t('forwardDynamic', { bind });
  }
}

export interface ForwardForm {
  readonly element: HTMLElement;
}

/** A small form that builds a ForwardSpec. `onAdd` gets a valid spec. */
export function createForwardForm(t: Translate, onAdd: (spec: ForwardSpec) => void): ForwardForm {
  // A div, not a form: the profile editor puts this inside its own form.
  const form = el('div', {
    class: 'kd-ssh-forward-form',
    role: 'group',
    'aria-label': t('forwardNew'),
  });
  const errorId = uniqueId('kd-ssh-fwd-err');
  const error = el('p', { id: errorId, class: 'kd-ssh-error', role: 'alert' });

  const typeId = uniqueId('kd-ssh-fwd');
  const type = el('select', { id: typeId });
  for (const [value, key] of [
    ['local', 'forwardTypeLocal'],
    ['remote', 'forwardTypeRemote'],
    ['dynamic', 'forwardTypeDynamic'],
  ] as const) {
    type.append(el('option', { value }, t(key)));
  }

  const makeInput = (labelKey: string, value: string, size: string) => {
    const id = uniqueId('kd-ssh-fwd');
    const input = el('input', {
      id,
      type: 'text',
      value,
      size,
      spellcheck: 'false',
      'aria-describedby': errorId,
    });
    const wrap = el('div', { class: 'kd-ssh-field' }, el('label', { for: id }, t(labelKey)), input);
    return { input, wrap };
  };
  const bindHost = makeInput('forwardBindHost', '127.0.0.1', '12');
  const bindPort = makeInput('forwardBindPort', '', '6');
  const destHost = makeInput('forwardDestHost', '', '12');
  const destPort = makeInput('forwardDestPort', '', '6');
  const add = el('button', { type: 'button', class: 'kd-ssh-button' }, t('forwardAdd'));

  form.append(
    el('div', { class: 'kd-ssh-field' }, el('label', { for: typeId }, t('forwardType')), type),
    bindHost.wrap,
    bindPort.wrap,
    destHost.wrap,
    destPort.wrap,
    add,
    error,
  );

  const allInputs = [bindHost.input, bindPort.input, destHost.input, destPort.input];
  const clearInvalid = (): void => {
    for (const input of allInputs) input.removeAttribute('aria-invalid');
  };
  const inputForError = (errorKey: string): HTMLInputElement | null => {
    switch (errorKey) {
      case 'forwardBadBindPort':
        return bindPort.input;
      case 'forwardBadDestHost':
        return destHost.input;
      case 'forwardBadDestPort':
        return destPort.input;
      default:
        return null;
    }
  };

  const syncType = (): void => {
    const hidden = type.value === 'dynamic';
    destHost.wrap.hidden = hidden;
    destPort.wrap.hidden = hidden;
    clearInvalid();
    error.textContent = '';
  };
  type.addEventListener('change', syncType);
  syncType();

  const submit = (): void => {
    clearInvalid();
    const result = parseForwardInput({
      type: type.value as ForwardSpec['type'],
      bindHost: bindHost.input.value,
      bindPort: bindPort.input.value,
      destHost: destHost.input.value,
      destPort: destPort.input.value,
    });
    if (!result.ok) {
      error.textContent = t(result.errorKey);
      const invalidInput = inputForError(result.errorKey);
      if (invalidInput) {
        invalidInput.setAttribute('aria-invalid', 'true');
        invalidInput.focus();
      }
      return;
    }
    error.textContent = '';
    onAdd(result.spec);
    bindPort.input.value = '';
    destHost.input.value = '';
    destPort.input.value = '';
  };
  add.addEventListener('click', submit);
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    submit();
  });

  return { element: form };
}
