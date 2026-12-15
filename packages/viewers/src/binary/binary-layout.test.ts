import { describe, expect, it } from 'vitest';
import {
  MAX_TRACK_PX,
  ROW_BYTES,
  encodedLength,
  formatOffset,
  hexMaxTop,
  layoutText,
  offsetDigits,
  offsetForScrollTop,
  parseHexBytes,
  parseOffset,
  pickTopRow,
  printable,
  resyncIndex,
  scrollTopFor,
  trackHeight,
  visibleChar,
} from './binary-layout';

const GB4 = 4 * 1024 ** 3;

function text(rows: ReturnType<typeof layoutText>): string[] {
  return rows.map((row) => row.cells.map((cell) => cell.text).join(''));
}

describe('offsets and bytes', () => {
  it('shows 8 hex digits up to 4 GB and more past it', () => {
    expect(offsetDigits(0)).toBe(8);
    expect(offsetDigits(GB4)).toBe(8);
    expect(offsetDigits(GB4 + 1)).toBe(9);
    expect(formatOffset(0x1f, 8)).toBe('0000001F');
  });

  it('shows printable ASCII and a dot for anything else', () => {
    expect(printable(0x41)).toBe('A');
    expect(printable(0x20)).toBe(' ');
    expect(printable(0x00)).toBe('.');
    expect(printable(0x7f)).toBe('.');
    expect(printable(0xe9)).toBe('.');
  });

  it('reads offsets in decimal or 0x hex', () => {
    expect(parseOffset('4096')).toBe(4096);
    expect(parseOffset(' 0x1000 ')).toBe(4096);
    expect(parseOffset('0XFF')).toBe(255);
    expect(parseOffset('1_000')).toBe(1000);
    expect(parseOffset('-1')).toBeNull();
    expect(parseOffset('12.5')).toBeNull();
    expect(parseOffset('0x')).toBeNull();
    expect(parseOffset('ff')).toBeNull();
    expect(parseOffset('99999999999999999999')).toBeNull();
  });

  it('reads hex bytes with or without spaces', () => {
    expect(Array.from(parseHexBytes('4A 6f 62')!)).toEqual([0x4a, 0x6f, 0x62]);
    expect(Array.from(parseHexBytes('0x4a6f')!)).toEqual([0x4a, 0x6f]);
    expect(parseHexBytes('4A6')).toBeNull();
    expect(parseHexBytes('zz')).toBeNull();
    expect(parseHexBytes('  ')).toBeNull();
  });

  it('counts text the way main encodes it', () => {
    expect(encodedLength('héllo', 'utf-8')).toBe(6);
    expect(encodedLength('héllo', 'utf-16le')).toBe(10);
    expect(encodedLength('héllo', 'windows-1252')).toBe(5);
  });
});

describe('the scaled scroll bar', () => {
  it('caps the scroll area, so a 4 GB file makes no element taller than Chromium draws', () => {
    const rows = GB4 / ROW_BYTES;
    expect(trackHeight(rows * 20, 600)).toBe(MAX_TRACK_PX);
    expect(trackHeight(1000, 600)).toBe(1000);
    expect(trackHeight(100, 600)).toBe(600);
  });

  it('maps the bottom of the scroll bar to the last screen of a 4 GB file', () => {
    const maxTop = hexMaxTop(GB4, 30);
    expect(maxTop).toBe(GB4 - 30 * ROW_BYTES);
    const range = MAX_TRACK_PX - 600;
    expect(offsetForScrollTop(range, maxTop, range)).toBe(maxTop);
    expect(offsetForScrollTop(0, maxTop, range)).toBe(0);
    expect(scrollTopFor(maxTop, maxTop, range)).toBe(range);
    const middle = offsetForScrollTop(range / 2, maxTop, range);
    expect(middle).toBe(Math.round(maxTop / 2));
    expect(scrollTopFor(middle, maxTop, range)).toBe(Math.round(range / 2));
  });

  it('keeps offsets and scroll positions inside their range', () => {
    expect(offsetForScrollTop(-5, 1000, 100)).toBe(0);
    expect(offsetForScrollTop(500, 1000, 100)).toBe(1000);
    expect(scrollTopFor(5000, 1000, 100)).toBe(100);
    expect(scrollTopFor(10, 0, 100)).toBe(0);
    expect(offsetForScrollTop(10, 1000, 0)).toBe(0);
  });

  it('has no hex scroll when the file fits on screen', () => {
    expect(hexMaxTop(100, 30)).toBe(0);
    expect(hexMaxTop(0, 30)).toBe(0);
  });
});

describe('text layout', () => {
  const options = { encoding: 'utf-8' as const, columns: 80, maxRows: 100, atEnd: true };

  it('ends rows at line breaks and wraps long lines', () => {
    const bytes = new TextEncoder().encode('ab\ncd\r\nef\rgh');
    const rows = layoutText(bytes, 0, options);
    expect(text(rows)).toEqual(['ab', 'cd', 'ef', 'gh']);
    expect(rows.map((row) => row.offset)).toEqual([0, 3, 7, 10]);
    expect(rows.every((row) => row.startsLine)).toBe(true);
    const wrapped = layoutText(new TextEncoder().encode('abcdefg'), 0, { ...options, columns: 3 });
    expect(text(wrapped)).toEqual(['abc', 'def', 'g']);
    expect(wrapped.map((row) => row.startsLine)).toEqual([true, false, false]);
  });

  it('shows control characters as symbols', () => {
    expect(visibleChar(0)).toBe('␀');
    expect(visibleChar(9)).toBe('␉');
    expect(visibleChar(0x7f)).toBe('␡');
    const rows = layoutText(Uint8Array.of(0x41, 0x00, 0x09, 0x42), 0, options);
    expect(text(rows)).toEqual(['A␀␉B']);
  });

  it('keeps the byte offset and length of every character', () => {
    const rows = layoutText(new TextEncoder().encode('aé€😀'), 100, options);
    expect(rows[0]!.cells.map((cell) => [cell.offset, cell.length])).toEqual([
      [100, 1],
      [101, 2],
      [103, 3],
      [106, 4],
    ]);
  });

  it('resyncs UTF-8 on the next lead byte when a page starts inside a character', () => {
    const bytes = new TextEncoder().encode('€x');
    const tail = bytes.subarray(1);
    expect(resyncIndex(tail, 1, 'utf-8')).toBe(2);
    const rows = layoutText(tail, 1, options);
    expect(text(rows)).toEqual(['x']);
    expect(rows[0]!.offset).toBe(3);
  });

  it('resyncs UTF-16 on an even offset', () => {
    const bytes = Uint8Array.of(0x00, 0x41, 0x00, 0x42, 0x00);
    expect(resyncIndex(bytes, 7, 'utf-16le')).toBe(1);
    const rows = layoutText(bytes, 7, { ...options, encoding: 'utf-16le' });
    expect(text(rows)).toEqual(['AB']);
    expect(rows[0]!.offset).toBe(8);
    const be = layoutText(Uint8Array.of(0x00, 0x41, 0xd8, 0x3d, 0xde, 0x00), 0, {
      ...options,
      encoding: 'utf-16be',
    });
    expect(text(be)).toEqual(['A\u{1f600}']);
  });

  it('holds back an incomplete last character until the end of the file', () => {
    const bytes = new TextEncoder().encode('a€').subarray(0, 3);
    const held = layoutText(bytes, 0, { ...options, atEnd: false });
    expect(text(held)).toEqual(['a']);
    const shown = layoutText(bytes, 0, options);
    expect(text(shown)).toEqual(['a�']);
    const utf16 = layoutText(Uint8Array.of(0x41, 0x00, 0x42), 0, {
      ...options,
      encoding: 'utf-16le',
      atEnd: false,
    });
    expect(text(utf16)).toEqual(['A']);
  });

  it('replaces bytes that are not UTF-8', () => {
    expect(text(layoutText(Uint8Array.of(0xff, 0x41, 0xc3, 0x41), 0, options))).toEqual(['�A�A']);
  });

  it('decodes single-byte encodings one byte per character', () => {
    const rows = layoutText(Uint8Array.of(0x80, 0xe9), 0, { ...options, encoding: 'windows-1252' });
    expect(text(rows)).toEqual(['€é']);
    const cyrillic = layoutText(Uint8Array.of(0xc1), 0, { ...options, encoding: 'koi8-r' });
    expect(text(cyrillic)).toEqual(['а']);
  });

  it('stops at maxRows', () => {
    const rows = layoutText(new TextEncoder().encode('a\nb\nc\nd'), 0, { ...options, maxRows: 2 });
    expect(text(rows)).toEqual(['a', 'b']);
  });
});

describe('pickTopRow', () => {
  const rows = layoutText(new TextEncoder().encode('l0\nl1\nl2\nl3\nl4\nl5'), 0, {
    encoding: 'utf-8',
    columns: 80,
    maxRows: 100,
    atEnd: true,
  });

  it('finds the row that holds an offset and moves from it', () => {
    expect(pickTopRow(rows, 7, 0, 2, false)?.offset).toBe(6);
    expect(pickTopRow(rows, 6, -1, 2, false)?.offset).toBe(3);
    expect(pickTopRow(rows, 6, 2, 2, false)?.offset).toBe(12);
    expect(pickTopRow(rows, 0, -5, 2, false)?.offset).toBe(0);
  });

  it('fills the view with the last rows at the end of the file', () => {
    expect(pickTopRow(rows, 17, 0, 3, true)?.offset).toBe(9);
    expect(pickTopRow(rows, 17, 0, 10, true)?.offset).toBe(0);
    expect(pickTopRow([], 0, 0, 3, true)).toBeNull();
  });
});
