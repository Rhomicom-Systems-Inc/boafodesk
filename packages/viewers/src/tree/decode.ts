export interface DecodedText {
  readonly text: string;
  readonly encoding: string;
  /** True when bytes that do not fit the encoding were replaced. */
  readonly lossy: boolean;
}

/** The encoding a byte order mark names, or null. */
export function encodingFromBom(bytes: Uint8Array): { encoding: string; length: number } | null {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8', length: 3 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'utf-16le', length: 2 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'utf-16be', length: 2 };
  }
  return null;
}

/** UTF-16 without a byte order mark starts `<?` as `3C 00 3F 00` or `00 3C 00 3F`. */
function encodingFromFirstBytes(bytes: Uint8Array): string | null {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x3c && bytes[1] === 0 && bytes[2] === 0x3f && bytes[3] === 0) {
      return 'utf-16le';
    }
    if (bytes[0] === 0 && bytes[1] === 0x3c && bytes[2] === 0 && bytes[3] === 0x3f) {
      return 'utf-16be';
    }
  }
  return null;
}

/** The `encoding` of an XML declaration at the start of single-byte-compatible text, or null. */
export function encodingFromDeclaration(bytes: Uint8Array): string | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 256));
  const declaration =
    /^<\?xml\s[^>]*?encoding\s*=\s*(?:"([A-Za-z0-9._-]+)"|'([A-Za-z0-9._-]+)')/.exec(head);
  return declaration ? (declaration[1] ?? declaration[2] ?? null) : null;
}

export class UnsupportedEncodingError extends Error {
  constructor(readonly encoding: string) {
    super(`The encoding "${encoding}" is not supported.`);
    this.name = 'UnsupportedEncodingError';
  }
}

function decodeAs(bytes: Uint8Array, encoding: string): DecodedText {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(encoding, { fatal: true });
  } catch {
    throw new UnsupportedEncodingError(encoding);
  }
  try {
    return { text: decoder.decode(bytes), encoding, lossy: false };
  } catch {
    return { text: new TextDecoder(encoding).decode(bytes), encoding, lossy: true };
  }
}

/**
 * Decodes a file the way its type says. A byte order mark wins. XML falls back
 * to the encoding in its declaration, JSON to UTF-8. The byte order mark is not
 * part of the text, so line and column numbers match what the editor shows.
 */
export function decodeBytes(bytes: Uint8Array, format: 'xml' | 'json'): DecodedText {
  const bom = encodingFromBom(bytes);
  if (bom) return decodeAs(bytes.subarray(bom.length), bom.encoding);
  if (format === 'xml') {
    const guessed = encodingFromFirstBytes(bytes);
    if (guessed) return decodeAs(bytes, guessed);
    const declared = encodingFromDeclaration(bytes);
    if (declared) return decodeAs(bytes, declared.toLowerCase());
  }
  return decodeAs(bytes, 'utf-8');
}
