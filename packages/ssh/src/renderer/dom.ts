import type { BoafodeskApi } from '@boafodesk/contracts';
import { getFocusableElements } from '@boafodesk/ui/modal';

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

export function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

/** The vault package's command that imports sessions saved by other apps. */
export const IMPORT_SESSIONS_COMMAND = 'vault.importSessions';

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

/** Keeps Tab / Shift+Tab focus inside an inline modal container. */
export function trapTabKey(container: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  const items = getFocusableElements(container);
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) return;
  const active = container.ownerDocument.activeElement;
  if (event.shiftKey && (active === first || !container.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !container.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}
