import { isObject, own } from './text';

/** Key of the spec's own document when it came from a file and has no URL. */
export const BASE_KEY = '';

export type RefTarget =
  /** In a document: key BASE_KEY or a remote URL without its fragment. */
  | { kind: 'document'; key: string; pointer: string[] | null }
  | { kind: 'remote'; url: string; origin: string; pointer: string[] | null }
  /** A local file (relative or file:) or another scheme: never followed. */
  | { kind: 'refused'; reason: 'file' | 'scheme' | 'invalid' };

/**
 * Classifies a $ref found in the document with key docKey (BASE_KEY for a
 * spec from a file, else the document's URL). Relative refs in a spec from
 * a file name local files and are refused; in a spec from a URL they
 * resolve against that URL. pointer is null for a fragment that is not a
 * JSON pointer.
 */
export function classifyRef(ref: string, docKey: string): RefTarget {
  if (ref.startsWith('#'))
    return { kind: 'document', key: docKey, pointer: parsePointer(ref.slice(1)) };
  let url: URL;
  try {
    url = docKey === BASE_KEY ? new URL(ref) : new URL(ref, docKey);
  } catch {
    // Not absolute, and there is no URL to resolve against: a local path.
    return { kind: 'refused', reason: docKey === BASE_KEY ? 'file' : 'invalid' };
  }
  if (url.protocol === 'file:') return { kind: 'refused', reason: 'file' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return { kind: 'refused', reason: 'scheme' };
  const pointer = parsePointer(url.hash.slice(1));
  url.hash = '';
  if (url.href === docKey) return { kind: 'document', key: docKey, pointer };
  return { kind: 'remote', url: url.href, origin: url.origin, pointer };
}

/** Splits a JSON pointer fragment ("/components/schemas/Pet") into tokens. */
export function parsePointer(fragment: string): string[] | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(fragment);
  } catch {
    return null;
  }
  if (decoded === '') return [];
  if (!decoded.startsWith('/')) return null;
  return decoded
    .slice(1)
    .split('/')
    .map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** The value a pointer names, or undefined. Only own properties are followed. */
export function resolvePointer(root: unknown, pointer: readonly string[]): unknown {
  let node = root;
  for (const token of pointer) {
    if (Array.isArray(node)) {
      if (!/^(0|[1-9]\d*)$/.test(token)) return undefined;
      node = node[Number(token)];
    } else if (isObject(node)) {
      node = own(node, token);
    } else {
      return undefined;
    }
    if (node === undefined) return undefined;
  }
  return node;
}

/** Keys whose values are data, not spec structure: $refs inside them are not references. */
function isDataKey(key: string): boolean {
  return (
    key === 'example' ||
    key === 'examples' ||
    key === 'default' ||
    key === 'enum' ||
    key.startsWith('x-')
  );
}

/** Keys of maps whose own keys are names chosen by the author, so a name like "default" is not data. */
const NAME_MAPS = new Set([
  'properties',
  'patternProperties',
  'definitions',
  '$defs',
  'schemas',
  'parameters',
  'responses',
  'requestBodies',
  'headers',
  'securitySchemes',
  'securityDefinitions',
  'links',
  'callbacks',
  'pathItems',
  'examples',
  'paths',
  'webhooks',
]);

/** Every $ref string in a document, with the JSON pointer of the object that holds it. */
export function collectRefs(root: unknown): Array<{ ref: string; at: string }> {
  const found: Array<{ ref: string; at: string }> = [];
  const walk = (node: unknown, at: string, parentKey: string | null): void => {
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${at}/${index}`, null));
      return;
    }
    if (!isObject(node)) return;
    const ref = own(node, '$ref');
    if (typeof ref === 'string') found.push({ ref, at: at || '/' });
    const namesMap = parentKey !== null && NAME_MAPS.has(parentKey);
    for (const [key, child] of Object.entries(node)) {
      if (key === '$ref' || (!namesMap && isDataKey(key))) continue;
      walk(child, `${at}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, key);
    }
  };
  walk(root, '', null);
  return found;
}
