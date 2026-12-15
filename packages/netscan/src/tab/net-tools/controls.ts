import { addressFamilySchema, type AddressFamily } from '@boafodesk/contracts';
import { el, setOptions, uniqueId, type Translate } from '../dom';

export function textInput(value: string, maxlength = 300): HTMLInputElement {
  const input = el('input', {
    type: 'text',
    class: 'kd-input kd-netscan-input',
    spellcheck: 'false',
    autocomplete: 'off',
    maxlength: String(maxlength),
  });
  input.value = value;
  return input;
}

export function familySelect(t: Translate, value: AddressFamily): HTMLSelectElement {
  const select = el('select', { class: 'kd-select' });
  setOptions(
    select,
    addressFamilySchema.options.map((family) => ({
      value: family,
      label: t(`nt.family.${family}`),
    })),
    value,
  );
  return select;
}

export function familyValue(select: HTMLSelectElement): AddressFamily {
  return addressFamilySchema.catch('auto').parse(select.value);
}

/** A line of help text, linked to its control with aria-describedby. */
export function describe(control: HTMLElement, text: string): HTMLElement {
  const id = uniqueId('kd-nettools-hint');
  control.setAttribute('aria-describedby', id);
  return el('p', { id, class: 'kd-netscan-muted' }, text);
}

/** Calls `listener` on every edit of a control. */
export function onEdit(control: HTMLElement, listener: () => void): void {
  control.addEventListener('input', listener);
  control.addEventListener('change', listener);
}

/** A table of text cells. Everything goes in through textContent. */
export function textTable(
  label: string,
  headings: readonly string[],
  rows: readonly (readonly string[])[],
): HTMLTableElement {
  return el(
    'table',
    { class: 'kd-nettools-table', 'aria-label': label },
    el(
      'thead',
      {},
      el('tr', {}, ...headings.map((heading) => el('th', { scope: 'col' }, heading))),
    ),
    el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map((cell) => el('td', {}, cell))))),
  );
}

/** Label and value pairs as a table with row headings. */
export function pairTable(
  label: string,
  pairs: readonly (readonly [string, string])[],
): HTMLTableElement {
  return el(
    'table',
    { class: 'kd-nettools-table kd-nettools-pairs', 'aria-label': label },
    el(
      'tbody',
      {},
      ...pairs.map(([name, value]) =>
        el('tr', {}, el('th', { scope: 'row' }, name), el('td', {}, value)),
      ),
    ),
  );
}
