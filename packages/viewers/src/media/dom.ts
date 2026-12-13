type Attributes = Record<string, string>;

export type Translate = (key: string, values?: Record<string, string | number>) => string;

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
    { type: 'button', class: `kd-btn kd-media-button ${extraClass}`.trim() },
    label,
  );
  node.addEventListener('click', run);
  return node;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 1536 becomes "1.5 KB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

let nextId = 0;

/** A document-unique id for linking labels and inputs. */
export function uniqueId(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

/** True when the platform's shortcut key is down: Cmd on macOS, Ctrl elsewhere. Either counts, as in a browser. */
export function hasCommandKey(event: KeyboardEvent | WheelEvent): boolean {
  return event.ctrlKey || event.metaKey;
}
