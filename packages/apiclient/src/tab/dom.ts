import type { BoafodeskApi } from '@boafodesk/contracts';

type Attributes = Record<string, string>;

/**
 * Creates an element with attributes and children. Strings become text
 * nodes, so nothing passed here is ever parsed as HTML.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

export function button(label: string, run: () => void, extraClass = ''): HTMLButtonElement {
  const node = el(
    'button',
    { type: 'button', class: `kd-btn kd-api-button ${extraClass}`.trim() },
    label,
  );
  node.addEventListener('click', run);
  return node;
}

export function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

export type Translate = (key: string, values?: Record<string, string | number>) => string;

let nextId = 0;

/** A document-unique id for linking labels and inputs. */
export function uniqueId(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

/** A labelled input, select or checkbox row. */
export function field(label: string, control: HTMLElement): HTMLElement {
  const id = control.id || uniqueId('kd-api-field');
  control.id = id;
  if (control instanceof HTMLInputElement && control.type === 'checkbox') {
    control.classList.add('kd-checkbox');
    return el('label', { class: 'kd-api-check', for: id }, control, label);
  }
  if (control instanceof HTMLSelectElement) {
    control.classList.add('kd-select');
  } else if (control instanceof HTMLInputElement) {
    control.classList.add('kd-input');
  }
  return el('div', { class: 'kd-field kd-api-field' }, el('label', { for: id }, label), control);
}

/** Replaces the options of a select and keeps the selected value when it still exists. */
export function setOptions(
  select: HTMLSelectElement,
  options: readonly { value: string; label: string }[],
  selected: string,
): void {
  select.replaceChildren(
    ...options.map((option) => el('option', { value: option.value }, option.label)),
  );
  select.value = selected;
}

/** The message of a rejected invoke, or a fallback. */
export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : String(error);
}

/** Human size, e.g. "1.5 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}
