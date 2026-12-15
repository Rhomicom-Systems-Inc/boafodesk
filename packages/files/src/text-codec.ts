import { isUtf8 } from 'node:buffer';
import chardet from 'chardet';
import iconv from 'iconv-lite';
import type { Eol } from '@boafodesk/contracts';

/** How much of the file is checked for NUL bytes and given to encoding detection. */
const BINARY_SAMPLE_BYTES = 8 * 1024;
const DETECT_SAMPLE_BYTES = 64 * 1024;

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);
const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);

export interface DecodedText {
  /** Text with LF line endings. */
  readonly text: string;
  readonly encoding: string;
  readonly bom: boolean;
  readonly eol: Eol;
}

export class BinaryFileError extends Error {
  constructor() {
    super('The file looks binary, so it is not opened as text');
    this.name = 'BinaryFileError';
  }
}

/**
 * How many bytes from the start of a file looksBinary needs: the sample
 * plus a UTF-8 byte order mark, which is skipped before the sample.
 */
export const BINARY_SNIFF_BYTES = BINARY_SAMPLE_BYTES + UTF8_BOM.length;

/**
 * True when decodeText would refuse these bytes as binary: a NUL byte in
 * the first 8 KB after any UTF-8 byte order mark, unless the bytes start
 * with a UTF-16 byte order mark. Needs only the first BINARY_SNIFF_BYTES.
 */
export function looksBinary(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (startsWith(head, UTF16LE_BOM) || startsWith(head, UTF16BE_BOM)) return false;
  const body = startsWith(head, UTF8_BOM) ? head.subarray(UTF8_BOM.length) : head;
  return body.subarray(0, BINARY_SAMPLE_BYTES).includes(0);
}

/**
 * Turns file bytes into editor text. The encoding comes from the byte order
 * mark if there is one, then UTF-8 if the bytes are valid UTF-8, then a
 * guess from a sample. Files with NUL bytes near the start are treated as
 * binary and refused, unless a UTF-16 BOM explains them.
 */
export function decodeText(bytes: Buffer): DecodedText {
  let encoding: string;
  let bom = true;
  let body: Buffer;
  if (startsWith(bytes, UTF8_BOM)) {
    encoding = 'utf-8';
    body = bytes.subarray(UTF8_BOM.length);
  } else if (startsWith(bytes, UTF16LE_BOM)) {
    encoding = 'utf-16le';
    body = bytes.subarray(UTF16LE_BOM.length);
  } else if (startsWith(bytes, UTF16BE_BOM)) {
    encoding = 'utf-16be';
    body = bytes.subarray(UTF16BE_BOM.length);
  } else {
    bom = false;
    body = bytes;
    encoding = '';
  }
  if (looksBinary(bytes)) throw new BinaryFileError();
  if (encoding === '') encoding = isUtf8(body) ? 'utf-8' : detectEncoding(body);

  const raw =
    encoding === 'utf-8'
      ? body.toString('utf8')
      : iconv.decode(body, encoding, { stripBOM: false });
  const { text, eol } = normalizeLineEndings(raw);
  return { text, encoding, bom, eol };
}

/** A guess for bytes that are not valid UTF-8. Falls back to UTF-8 when unsure. */
export function detectEncoding(bytes: Buffer): string {
  const guess = chardet.detect(bytes.subarray(0, DETECT_SAMPLE_BYTES));
  if (guess === null) return 'utf-8';
  const name = guess.toLowerCase();
  return iconv.encodingExists(name) ? name : 'utf-8';
}

/**
 * Converts CRLF and lone CR to LF. Reports CRLF when the file has at least
 * as many CRLF as lone LF line ends, so a mixed file is saved with the more
 * common one.
 */
export function normalizeLineEndings(raw: string): { text: string; eol: Eol } {
  // Most files have no CR at all; skip the scan and the copy for them.
  if (raw.indexOf('\r') === -1) return { text: raw, eol: 'lf' };
  let crlf = 0;
  let lf = 0;
  for (let i = raw.indexOf('\n'); i !== -1; i = raw.indexOf('\n', i + 1)) {
    if (i > 0 && raw.charCodeAt(i - 1) === 13) crlf++;
    else lf++;
  }
  return { text: raw.replace(/\r\n?/g, '\n'), eol: crlf > 0 && crlf >= lf ? 'crlf' : 'lf' };
}

/** The text holds characters the file's encoding cannot store. Nothing is written. */
export class EncodingLossError extends Error {
  constructor(readonly encoding: string) {
    super(
      isUtf8Name(encoding)
        ? 'The text has characters that cannot be saved as UTF-8.'
        : `This file's encoding (${encoding}) can't hold some characters in the text. Use Save As to save it as UTF-8.`,
    );
    this.name = 'EncodingLossError';
  }
}

/**
 * Turns editor text (LF) into file bytes with the given line ends, encoding
 * and BOM. The bytes are decoded again and compared with the text, and an
 * EncodingLossError is thrown on any difference, so characters the encoding
 * cannot hold are never replaced by "?" on disk. This also catches U+FFFD
 * that a wrong encoding guess put into the text when the file was opened.
 */
export function encodeText(text: string, encoding: string, bom: boolean, eol: Eol): Buffer {
  const name = encoding.toLowerCase();
  if (!iconv.encodingExists(name)) throw new Error(`Unknown encoding: ${encoding}`);
  const lines = eol === 'crlf' ? text.replace(/\r?\n/g, '\r\n') : text;
  const utf8 = isUtf8Name(name);
  const body = utf8 ? Buffer.from(lines, 'utf8') : iconv.encode(lines, name);
  const back = utf8 ? body.toString('utf8') : iconv.decode(body, name, { stripBOM: false });
  // Single-byte tables map U+FFFD back to a byte with no character, so the
  // round trip alone would pass and merge different unknown bytes into one.
  const replaced = !utf8 && !name.startsWith('utf') && lines.includes('\uFFFD');
  if (back !== lines || replaced) throw new EncodingLossError(name);
  const mark = bom ? bomFor(name) : null;
  return mark ? Buffer.concat([mark, body]) : body;
}

function isUtf8Name(encoding: string): boolean {
  return encoding === 'utf-8' || encoding === 'utf8';
}

/** The BOM for encodings that have one. Other encodings are written without. */
function bomFor(encoding: string): Buffer | null {
  if (isUtf8Name(encoding)) return UTF8_BOM;
  if (encoding === 'utf-16le' || encoding === 'utf16le') return UTF16LE_BOM;
  if (encoding === 'utf-16be' || encoding === 'utf16be') return UTF16BE_BOM;
  return null;
}

function startsWith(bytes: Buffer, prefix: Buffer): boolean {
  return bytes.length >= prefix.length && bytes.subarray(0, prefix.length).equals(prefix);
}
