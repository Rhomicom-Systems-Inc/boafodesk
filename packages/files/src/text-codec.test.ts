import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import {
  BinaryFileError,
  EncodingLossError,
  decodeText,
  encodeText,
  normalizeLineEndings,
} from './text-codec';

describe('decodeText', () => {
  it('reads plain UTF-8', () => {
    expect(decodeText(Buffer.from('héllo\nworld\n'))).toEqual({
      text: 'héllo\nworld\n',
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
    });
  });

  it('reads an empty file as UTF-8', () => {
    expect(decodeText(Buffer.alloc(0))).toEqual({
      text: '',
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
    });
  });

  it('detects a UTF-8 BOM and drops it from the text', () => {
    const decoded = decodeText(Buffer.from('﻿abc', 'utf8'));
    expect(decoded).toMatchObject({ text: 'abc', encoding: 'utf-8', bom: true });
  });

  it('detects UTF-16 LE and BE by their BOM, despite the NUL bytes', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a\r\nb', 'utf16le')]);
    expect(decodeText(le)).toEqual({ text: 'a\nb', encoding: 'utf-16le', bom: true, eol: 'crlf' });
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode('ab', 'utf-16be')]);
    expect(decodeText(be)).toMatchObject({ text: 'ab', encoding: 'utf-16be', bom: true });
  });

  it('refuses binary files', () => {
    expect(() => decodeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toThrow(
      BinaryFileError,
    );
  });

  it('guesses a legacy encoding for bytes that are not UTF-8', () => {
    const text = 'Le café est très chaud. Il était une fois un garçon qui aimait la crème brûlée.';
    const decoded = decodeText(iconv.encode(text, 'windows-1252'));
    expect(decoded.encoding).not.toBe('utf-8');
    expect(decoded.text).toBe(text);
  });
});

describe('normalizeLineEndings', () => {
  it('reports CRLF and converts it to LF', () => {
    expect(normalizeLineEndings('a\r\nb\r\n')).toEqual({ text: 'a\nb\n', eol: 'crlf' });
  });

  it('picks the more common ending in a mixed file, CRLF on a tie', () => {
    expect(normalizeLineEndings('a\r\nb\nc\n').eol).toBe('lf');
    expect(normalizeLineEndings('a\r\nb\r\nc\n').eol).toBe('crlf');
    expect(normalizeLineEndings('a\r\nb\n').eol).toBe('crlf');
  });

  it('converts lone CR to LF', () => {
    expect(normalizeLineEndings('a\rb\r')).toEqual({ text: 'a\nb\n', eol: 'lf' });
  });

  it('reports LF for a file without line ends', () => {
    expect(normalizeLineEndings('abc').eol).toBe('lf');
  });

  it('reads and normalizes a 50 MB ASCII log quickly', () => {
    const line = '2026-12-07T10:00:00.000Z INFO request handled in 12 ms path=/api/items\r\n';
    const bytes = Buffer.from(line.repeat(Math.ceil((50 * 1024 * 1024) / line.length)));
    const started = performance.now();
    const decoded = decodeText(bytes);
    const elapsed = performance.now() - started;
    expect(decoded.eol).toBe('crlf');
    expect(decoded.text.length).toBe(bytes.length - bytes.length / line.length);
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('encodeText', () => {
  it('writes LF text with CRLF when asked', () => {
    expect(encodeText('a\nb', 'utf-8', false, 'crlf').toString()).toBe('a\r\nb');
  });

  it('adds the BOM for UTF-8 and UTF-16', () => {
    expect([...encodeText('a', 'utf-8', true, 'lf')]).toEqual([0xef, 0xbb, 0xbf, 0x61]);
    expect([...encodeText('a', 'utf-16le', true, 'lf')]).toEqual([0xff, 0xfe, 0x61, 0x00]);
    expect([...encodeText('a', 'utf-16be', true, 'lf')]).toEqual([0xfe, 0xff, 0x00, 0x61]);
  });

  it('round-trips through decodeText', () => {
    for (const encoding of ['utf-8', 'utf-16le', 'windows-1252']) {
      const bytes = encodeText('café\nline two\n', encoding, encoding !== 'windows-1252', 'crlf');
      const decoded = decodeText(bytes);
      expect(decoded.text).toBe('café\nline two\n');
      expect(decoded.eol).toBe('crlf');
    }
  });

  it('refuses text the encoding cannot hold instead of writing "?"', () => {
    expect(() => encodeText('price: 5 €, emoji 😀', 'windows-1252', false, 'lf')).toThrow(
      "This file's encoding (windows-1252) can't hold some characters in the text. Use Save As to save it as UTF-8.",
    );
    expect(() => encodeText('Ω', 'iso-8859-1', false, 'lf')).toThrow(EncodingLossError);
    expect(encodeText('5 €', 'windows-1252', false, 'lf')).toEqual(Buffer.from([0x35, 0x20, 0x80]));
  });

  it('refuses U+FFFD left by a wrong encoding guess', () => {
    // 0x81 has no character in windows-1252, so decoding gives U+FFFD.
    const text = iconv.decode(Buffer.from([0x61, 0x81]), 'windows-1252');
    expect(text).toBe('a\uFFFD');
    expect(() => encodeText(text, 'windows-1252', false, 'lf')).toThrow(EncodingLossError);
    expect(encodeText(text, 'utf-8', false, 'lf').toString('utf8')).toBe(text);
  });

  it('refuses a lone surrogate in UTF-8', () => {
    expect(() => encodeText('a\uD800b', 'utf-8', false, 'lf')).toThrow(
      'The text has characters that cannot be saved as UTF-8.',
    );
  });

  it('refuses an unknown encoding', () => {
    expect(() => encodeText('a', 'no-such-encoding', false, 'lf')).toThrow(/Unknown encoding/);
  });
});
