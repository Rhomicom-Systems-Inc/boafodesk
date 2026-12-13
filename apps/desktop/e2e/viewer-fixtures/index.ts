import { closeSync, mkdirSync, openSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  AVIF_BASE64,
  BMP_BASE64,
  GIF_BASE64,
  ICO_BASE64,
  JPG_BASE64,
  WEBP_BASE64,
} from './binary-fixtures';
import {
  cjkDocument,
  damagedDocument,
  encryptedDocument,
  fontMatrixDocument,
  javascriptDocument,
  jpxDocument,
  launchDocument,
  longDocument,
  outlineDocument,
  standardFontsDocument,
} from './pdf-fixtures';

export const ENCRYPTED_PDF_PASSWORD = 'open-sesame';

/** The picture types the image viewer opens, and the file name each fixture gets. */
export const IMAGE_FIXTURES = ['png', 'jpg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg'] as const;

export const PDF_FIXTURES = {
  outline: 'outline.pdf',
  javascript: 'javascript.pdf',
  launch: 'launch.pdf',
  fontMatrix: 'font-matrix.pdf',
  encrypted: 'encrypted.pdf',
  damaged: 'damaged.pdf',
  cjk: 'cjk.pdf',
  standardFonts: 'standard-fonts.pdf',
  jpx: 'jpx.pdf',
  long: 'long-1000-pages.pdf',
} as const;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <rect width="64" height="64" fill="#2a6fdb"/><circle cx="32" cy="32" r="20" fill="#ffd400"/>
</svg>
`;

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/** A 16 x 16 checkerboard with transparent squares, so the checkerboard background shows. */
export function pngFixture(): Buffer {
  const size = 16;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows: number[] = [];
  for (let y = 0; y < size; y += 1) {
    rows.push(0);
    for (let x = 0; x < size; x += 1) {
      if ((x + y) % 2 === 0) rows.push(220, 40, 40, 255);
      else rows.push(40, 40, 220, 128);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.from(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A file of the given size that takes no disk space where the file system allows holes. */
export function writeSparseFile(path: string, size: number, head: Buffer): void {
  const fd = openSync(path, 'w');
  try {
    writeSync(fd, head);
  } finally {
    closeSync(fd);
  }
  truncateSync(path, size);
}

export interface ViewerFixtures {
  readonly directory: string;
  readonly images: Readonly<Record<(typeof IMAGE_FIXTURES)[number], string>>;
  readonly pdfs: Readonly<Record<keyof typeof PDF_FIXTURES, string>>;
  readonly hugePng: string;
  readonly hugePdf: string;
}

/** Writes every fixture into `directory`, which is created if needed. */
export function writeViewerFixtures(directory: string): ViewerFixtures {
  mkdirSync(directory, { recursive: true });
  const at = (name: string): string => join(directory, name);

  const imageBytes: Record<(typeof IMAGE_FIXTURES)[number], Buffer> = {
    png: pngFixture(),
    jpg: Buffer.from(JPG_BASE64, 'base64'),
    gif: Buffer.from(GIF_BASE64, 'base64'),
    webp: Buffer.from(WEBP_BASE64, 'base64'),
    avif: Buffer.from(AVIF_BASE64, 'base64'),
    bmp: Buffer.from(BMP_BASE64, 'base64'),
    ico: Buffer.from(ICO_BASE64, 'base64'),
    svg: Buffer.from(SVG, 'utf8'),
  };
  const images = {} as Record<(typeof IMAGE_FIXTURES)[number], string>;
  for (const extension of IMAGE_FIXTURES) {
    images[extension] = at(`sample.${extension}`);
    writeFileSync(images[extension], imageBytes[extension]);
  }

  const builders: Record<keyof typeof PDF_FIXTURES, () => Buffer> = {
    outline: outlineDocument,
    javascript: javascriptDocument,
    launch: launchDocument,
    fontMatrix: fontMatrixDocument,
    encrypted: () => encryptedDocument(ENCRYPTED_PDF_PASSWORD),
    damaged: damagedDocument,
    cjk: cjkDocument,
    standardFonts: standardFontsDocument,
    jpx: jpxDocument,
    long: () => longDocument(1000),
  };
  const pdfs = {} as Record<keyof typeof PDF_FIXTURES, string>;
  for (const key of Object.keys(PDF_FIXTURES) as (keyof typeof PDF_FIXTURES)[]) {
    pdfs[key] = at(PDF_FIXTURES[key]);
    writeFileSync(pdfs[key], builders[key]());
  }

  const hugePng = at('huge.png');
  writeSparseFile(hugePng, 70 * 1024 * 1024, pngFixture());
  const hugePdf = at('huge.pdf');
  writeSparseFile(hugePdf, 300 * 1024 * 1024, Buffer.from('%PDF-1.7\n', 'latin1'));
  return { directory, images, pdfs, hugePng, hugePdf };
}
