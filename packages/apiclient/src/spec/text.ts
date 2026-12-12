/** Helpers that turn untrusted spec values into bounded plain text. */

// Control characters other than tab and line feed.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** A string value as plain text of at most max characters, or null when it is not a string. */
export function plain(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  return clip(value.replace(CONTROL, ''), max);
}

/** Cuts text to max characters, ending with an ellipsis when it was cut. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * A value as pretty JSON text of at most max characters. Stops building as
 * soon as the limit is passed, so a huge example costs no more than max.
 */
export function jsonText(value: unknown, max: number): string {
  const parts: string[] = [];
  let length = 0;
  const emit = (part: string): boolean => {
    parts.push(part);
    length += part.length;
    return length <= max;
  };
  const walk = (node: unknown, indent: string): boolean => {
    if (node === null || typeof node !== 'object') {
      const scalar = JSON.stringify(node);
      return emit(scalar === undefined ? 'null' : scalar);
    }
    const inner = `${indent}  `;
    if (Array.isArray(node)) {
      if (node.length === 0) return emit('[]');
      if (!emit('[\n')) return false;
      for (let i = 0; i < node.length; i += 1) {
        if (!emit(inner) || !walk(node[i], inner)) return false;
        if (!emit(i < node.length - 1 ? ',\n' : '\n')) return false;
      }
      return emit(`${indent}]`);
    }
    const entries = Object.entries(node);
    if (entries.length === 0) return emit('{}');
    if (!emit('{\n')) return false;
    for (let i = 0; i < entries.length; i += 1) {
      const [key, child] = entries[i] as [string, unknown];
      if (!emit(`${inner}${JSON.stringify(key)}: `) || !walk(child, inner)) return false;
      if (!emit(i < entries.length - 1 ? ',\n' : '\n')) return false;
    }
    return emit(`${indent}}`);
  };
  walk(value, '');
  return clip(parts.join(''), max);
}

/** True for a plain object (not an array or null). */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An own property of an object, never one from its prototype. */
export function own(value: unknown, key: string): unknown {
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}
