type Attributes = Record<string, string>;

/** Creates an element with attributes and children. */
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
    { type: 'button', class: `kd-btn kd-vnc-button ${extraClass}`.trim() },
    label,
  );
  node.addEventListener('click', run);
  return node;
}

/** A button that stays pressed or not, for the toolbar options. */
export function toggleButton(
  label: string,
  pressed: boolean,
  change: (pressed: boolean) => void,
): HTMLButtonElement {
  const node = button(label, () => {
    const next = node.getAttribute('aria-pressed') !== 'true';
    node.setAttribute('aria-pressed', String(next));
    change(next);
  });
  node.setAttribute('aria-pressed', String(pressed));
  return node;
}

export function setPressed(node: HTMLButtonElement, pressed: boolean): void {
  node.setAttribute('aria-pressed', String(pressed));
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type Translate = (key: string, values?: Record<string, string | number>) => string;

let nextId = 0;

/** A document-unique id for linking labels and inputs. */
export function uniqueId(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

/** A labelled input or select. */
export function field(label: string, control: HTMLInputElement | HTMLSelectElement): HTMLElement {
  const id = control.id || uniqueId('kd-vnc-field');
  control.id = id;
  control.classList.add(control instanceof HTMLSelectElement ? 'kd-select' : 'kd-input');
  return el('div', { class: 'kd-field kd-vnc-field' }, el('label', { for: id }, label), control);
}
