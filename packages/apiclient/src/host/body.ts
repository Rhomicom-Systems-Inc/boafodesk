/** How a response body is treated, decided from its Content-Type. */
export type BodyKind = 'text' | 'binary' | 'unknown';

const TEXT_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/ecmascript',
  'application/x-www-form-urlencoded',
  'application/yaml',
  'application/x-yaml',
  'application/graphql',
  'application/x-ndjson',
  'application/sql',
  'application/csv',
  'image/svg+xml',
]);

export function bodyKindOf(contentType: string | null): BodyKind {
  if (contentType === null) return 'unknown';
  const essence = mediaTypeOf(contentType);
  if (essence === '') return 'unknown';
  if (essence.startsWith('text/') || TEXT_TYPES.has(essence)) return 'text';
  if (/\+(json|xml|yaml)$/.test(essence)) return 'text';
  return 'binary';
}

/** "Text/HTML; charset=utf-8" becomes "text/html". */
export function mediaTypeOf(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

function charsetOf(contentType: string | null): string {
  const match = contentType ? /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType) : null;
  return match?.[1] ?? 'utf-8';
}

/** Decodes body bytes with the charset the Content-Type names, UTF-8 when none or unknown. */
export function decodeText(bytes: Uint8Array, contentType: string | null): string {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charsetOf(contentType));
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  return decoder.decode(bytes);
}

/**
 * For a body without a usable Content-Type: text when it has no NUL byte
 * and is valid UTF-8. bytes may be the start of a longer body, so a
 * character cut at the end does not count against it.
 */
export function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
    return true;
  } catch {
    return false;
  }
}
