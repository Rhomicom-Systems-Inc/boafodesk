import type { BinaryTextEncoding } from '@boafodesk/contracts';

/** Bytes in one Hex mode row. */
export const ROW_BYTES = 16;
/**
 * The tallest scrolling content the view makes. Chromium stops drawing elements
 * past about 33 million pixels, and a 4 GB file has 268 million hex rows, so
 * past this height the scroll bar is scaled: its position maps to a byte
 * offset, not to a pixel row.
 */
export const MAX_TRACK_PX = 8_000_000;

/** Hex digits in the offset column: 8, or more for files past 4 GB. */
export function offsetDigits(size: number): number {
  return Math.max(8, Math.max(0, size - 1).toString(16).length);
}

export function formatOffset(offset: number, digits: number): string {
  return offset.toString(16).toUpperCase().padStart(digits, '0');
}

export function hexByte(byte: number): string {
  return byte.toString(16).toUpperCase().padStart(2, '0');
}

/** The character Hex mode shows for a byte: printable ASCII as itself, anything else as a dot. */
export function printable(byte: number): string {
  return byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.';
}

/** "4096" or "0x1000" as a number, or null when it is neither. */
export function parseOffset(text: string): number | null {
  const value = text.trim().replace(/_/g, '');
  let parsed: number;
  if (/^0x[0-9a-f]+$/i.test(value)) parsed = Number.parseInt(value.slice(2), 16);
  else if (/^[0-9]+$/.test(value)) parsed = Number(value);
  else return null;
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** "4A 6F" or "4a6f" as bytes, or null when it is not whole hex bytes. */
export function parseHexBytes(text: string): Uint8Array<ArrayBuffer> | null {
  const value = text.replace(/[\s,]+/g, '').replace(/^0x/i, '');
  if (value.length === 0 || value.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// ---- The scaled scroll bar ----

/** Height of the scrolling content for rows `naturalPx` tall in a viewport `viewportPx` tall. */
export function trackHeight(naturalPx: number, viewportPx: number): number {
  return Math.max(viewportPx, Math.min(Math.ceil(naturalPx), MAX_TRACK_PX));
}

/**
 * The scroll position that shows `offset` at the top, for a view whose top
 * can go from 0 to `maxTop` bytes and whose scroll bar moves `scrollRange`
 * pixels.
 */
export function scrollTopFor(offset: number, maxTop: number, scrollRange: number): number {
  if (maxTop <= 0 || scrollRange <= 0) return 0;
  return Math.round((Math.min(offset, maxTop) / maxTop) * scrollRange);
}

/** The byte offset a scroll position stands for. The inverse of scrollTopFor. */
export function offsetForScrollTop(scrollTop: number, maxTop: number, scrollRange: number): number {
  if (maxTop <= 0 || scrollRange <= 0) return 0;
  const fraction = Math.min(1, Math.max(0, scrollTop / scrollRange));
  return Math.round(fraction * maxTop);
}

/** The largest top offset in Hex mode: the last row sits at the bottom of the view. */
export function hexMaxTop(size: number, visibleRows: number): number {
  const rows = Math.ceil(size / ROW_BYTES);
  return Math.max(0, rows - visibleRows) * ROW_BYTES;
}

// ---- Text mode ----

/** One character of Text mode and the bytes it came from. */
export interface TextCell {
  readonly offset: number;
  readonly length: number;
  readonly text: string;
}

export interface TextRow {
  /** File offset of the row's first byte. */
  readonly offset: number;
  /** File offset just past the row, including its line break. */
  readonly end: number;
  readonly cells: readonly TextCell[];
  /** True when the row starts a line: at the start of the file or after a line break. */
  readonly startsLine: boolean;
}

/** One decoded character, or null when the bytes end inside it. */
type Step = { readonly length: number; readonly code: number } | null;
type Decoder = (bytes: Uint8Array, index: number) => Step;

const REPLACEMENT = 0xfffd;

function utf8Step(bytes: Uint8Array, index: number): Step {
  const lead = bytes[index]!;
  if (lead < 0x80) return { length: 1, code: lead };
  let length: number;
  let code: number;
  let min: number;
  if (lead >= 0xc2 && lead <= 0xdf) {
    length = 2;
    code = lead & 0x1f;
    min = 0x80;
  } else if (lead >= 0xe0 && lead <= 0xef) {
    length = 3;
    code = lead & 0x0f;
    min = 0x800;
  } else if (lead >= 0xf0 && lead <= 0xf4) {
    length = 4;
    code = lead & 0x07;
    min = 0x10000;
  } else {
    return { length: 1, code: REPLACEMENT };
  }
  for (let i = 1; i < length; i += 1) {
    if (index + i >= bytes.length) return null;
    const next = bytes[index + i]!;
    if ((next & 0xc0) !== 0x80) return { length: i, code: REPLACEMENT };
    code = (code << 6) | (next & 0x3f);
  }
  const valid = code >= min && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return { length, code: valid ? code : REPLACEMENT };
}

function utf16Step(littleEndian: boolean): Decoder {
  const unit = (bytes: Uint8Array, at: number): number =>
    littleEndian ? bytes[at]! | (bytes[at + 1]! << 8) : (bytes[at]! << 8) | bytes[at + 1]!;
  return (bytes, index) => {
    if (index + 2 > bytes.length) return null;
    const first = unit(bytes, index);
    if (first < 0xd800 || first > 0xdfff) return { length: 2, code: first };
    if (first > 0xdbff) return { length: 2, code: REPLACEMENT };
    if (index + 4 > bytes.length) return null;
    const second = unit(bytes, index + 2);
    if (second < 0xdc00 || second > 0xdfff) return { length: 2, code: REPLACEMENT };
    return { length: 4, code: 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00) };
  };
}

const singleByteTables = new Map<string, Uint32Array>();

/** A single-byte encoding as a table of 256 code points, built once with TextDecoder. */
function singleByteStep(encoding: string): Decoder {
  let table = singleByteTables.get(encoding);
  if (table === undefined) {
    const decoder = new TextDecoder(encoding);
    table = new Uint32Array(256);
    for (let byte = 0; byte < 256; byte += 1) {
      table[byte] = decoder.decode(Uint8Array.of(byte)).codePointAt(0) ?? REPLACEMENT;
    }
    singleByteTables.set(encoding, table);
  }
  const codes = table;
  return (bytes, index) => ({ length: 1, code: codes[bytes[index]!]! });
}

function decoderFor(encoding: BinaryTextEncoding): Decoder {
  if (encoding === 'utf-8') return utf8Step;
  if (encoding === 'utf-16le') return utf16Step(true);
  if (encoding === 'utf-16be') return utf16Step(false);
  return singleByteStep(encoding);
}

/** Bytes one character of `encoding` can take at most. */
export function maxCharBytes(encoding: BinaryTextEncoding): number {
  if (encoding === 'utf-8' || encoding.startsWith('utf-16')) return 4;
  return 1;
}

/**
 * Where decoding may start in `bytes`, which begin at file offset `start`.
 * A read can begin inside a character: UTF-8 skips up to three continuation
 * bytes to the next lead byte, and UTF-16 starts at an even file offset.
 */
export function resyncIndex(
  bytes: Uint8Array,
  start: number,
  encoding: BinaryTextEncoding,
): number {
  if (encoding === 'utf-8') {
    let index = 0;
    while (index < 3 && index < bytes.length && (bytes[index]! & 0xc0) === 0x80) index += 1;
    return index;
  }
  if (encoding.startsWith('utf-16')) return Math.min(bytes.length, start % 2);
  return 0;
}

/** How Text mode shows a code point: control characters as their symbols. */
export function visibleChar(code: number): string {
  if (code < 0x20) return String.fromCodePoint(0x2400 + code);
  if (code === 0x7f) return '␡';
  return String.fromCodePoint(code);
}

const LF = 0x0a;
const CR = 0x0d;

export interface TextLayoutOptions {
  readonly encoding: BinaryTextEncoding;
  /** Characters per row before a long line wraps. */
  readonly columns: number;
  /** Stop after this many rows. */
  readonly maxRows: number;
  /** True when `bytes` reach the end of the file, so an incomplete last character is shown. */
  readonly atEnd: boolean;
}

/**
 * Lays out rows of text from `bytes`, which begin at file offset `start`.
 * A line break ends a row and a long line wraps at `columns`. Bytes that end
 * inside a character are held back unless `atEnd`, so the next read can
 * finish the character.
 */
export function layoutText(
  bytes: Uint8Array,
  start: number,
  options: TextLayoutOptions,
): TextRow[] {
  const step = decoderFor(options.encoding);
  const columns = Math.max(1, options.columns);
  const rows: TextRow[] = [];
  let index = resyncIndex(bytes, start, options.encoding);
  let rowStart = index;
  let startsLine = start + index === 0;
  let cells: TextCell[] = [];
  let pendingCr = false;
  const finishRow = (end: number, broke: boolean): void => {
    rows.push({ offset: start + rowStart, end: start + end, cells, startsLine });
    cells = [];
    rowStart = end;
    startsLine = broke;
  };
  while (index < bytes.length && rows.length < options.maxRows) {
    let decoded = step(bytes, index);
    if (decoded === null) {
      if (!options.atEnd) break;
      decoded = { length: bytes.length - index, code: REPLACEMENT };
    }
    const { length, code } = decoded;
    if (pendingCr) {
      pendingCr = false;
      if (code === LF) {
        // CR LF is one line break: the row already ended at the CR.
        index += length;
        rowStart = index;
        continue;
      }
    }
    if (code === LF || code === CR) {
      index += length;
      finishRow(index, true);
      pendingCr = code === CR;
      continue;
    }
    if (cells.length >= columns) finishRow(index, false);
    if (rows.length >= options.maxRows) break;
    cells.push({ offset: start + index, length, text: visibleChar(code) });
    index += length;
  }
  if (cells.length > 0 && rows.length < options.maxRows) {
    rows.push({ offset: start + rowStart, end: start + index, cells, startsLine });
  }
  return rows;
}

/**
 * The row to put at the top of the view near `anchor`, moved `delta` rows.
 * `rows` are laid out from somewhere before the anchor. Rows before the first
 * one that starts a line may wrap differently from a layout that started
 * earlier, so they are only used when nothing better exists. At the end of
 * the file the last `visibleRows` rows fill the view.
 */
export function pickTopRow(
  rows: readonly TextRow[],
  anchor: number,
  delta: number,
  visibleRows: number,
  atEnd: boolean,
): TextRow | null {
  if (rows.length === 0) return null;
  let index = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i]!.offset <= anchor) index = i;
    else break;
  }
  let target = Math.min(rows.length - 1, Math.max(0, index + delta));
  if (atEnd && rows.length - target < visibleRows) target = Math.max(0, rows.length - visibleRows);
  return rows[target]!;
}

/** The bytes of `text` in `encoding`, counted the way main's encoder writes them. */
export function encodedLength(text: string, encoding: BinaryTextEncoding): number {
  if (encoding === 'utf-8') return new TextEncoder().encode(text).length;
  if (encoding.startsWith('utf-16')) return text.length * 2;
  return Array.from(text).length;
}
