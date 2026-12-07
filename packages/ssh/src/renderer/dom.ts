import type { KentedeskApi } from '@kentedesk/contracts';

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

export function kentedesk(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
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
