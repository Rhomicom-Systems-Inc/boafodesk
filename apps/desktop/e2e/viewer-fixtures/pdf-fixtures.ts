import { createHash } from 'node:crypto';
import { JPEG2000_BASE64 } from './binary-fixtures';
import { LETTER, PdfBuilder, streamObject, textContent } from './pdf-builder';

interface PageParts {
  readonly content: string | Buffer;
  /** Extra page dictionary entries, such as /Annots. */
  readonly extra?: string;
  /** Replaces the default resources. */
  readonly resources?: string;
  /** Turns the content bytes into what is stored, for encrypted files. */
  readonly transform?: (data: Buffer, objectNumber: number) => Buffer;
}

interface DocumentSpec {
  readonly pageCount: number;
  /** Adds the font objects and returns the text of a /Font resource dictionary. */
  readonly fonts?: (builder: PdfBuilder) => string;
  readonly page: (index: number, pageRefs: readonly string[], builder: PdfBuilder) => PageParts;
  readonly catalogExtra?: (pageRefs: readonly string[], builder: PdfBuilder) => string;
  readonly trailerExtra?: (builder: PdfBuilder) => string;
  readonly mediaBox?: string;
}

const HELVETICA = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

function buildDocument(spec: DocumentSpec): Buffer {
  const builder = new PdfBuilder();
  const catalog = builder.reserve();
  const tree = builder.reserve();
  const fontResource = spec.fonts
    ? spec.fonts(builder)
    : `/Font << /F1 ${builder.add(HELVETICA)} 0 R >>`;
  const pageNumbers = Array.from({ length: spec.pageCount }, () => builder.reserve());
  const pageRefs = pageNumbers.map((number) => `${number} 0 R`);
  pageNumbers.forEach((number, index) => {
    const parts = spec.page(index, pageRefs, builder);
    const raw = Buffer.isBuffer(parts.content)
      ? parts.content
      : Buffer.from(parts.content, 'latin1');
    const contentNumber = builder.next();
    const stored = parts.transform ? parts.transform(raw, contentNumber) : raw;
    builder.add(streamObject('', stored));
    builder.set(
      number,
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox ${spec.mediaBox ?? LETTER} ` +
        `/Contents ${contentNumber} 0 R /Resources << ${parts.resources ?? fontResource} >> ${parts.extra ?? ''} >>`,
    );
  });
  builder.set(tree, `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${spec.pageCount} >>`);
  const extra = spec.catalogExtra?.(pageRefs, builder) ?? '';
  builder.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R ${extra} >>`);
  return builder.build(catalog, spec.trailerExtra?.(builder) ?? '');
}

/**
 * Five pages with an outline (two levels), an internal link, a web link and
 * the word "needle" three times (once on page 2, twice on page 4).
 */
export function outlineDocument(): Buffer {
  return buildDocument({
    pageCount: 5,
    page: (index, refs, builder) => {
      const lines = [`Page ${index + 1} of the sample document`];
      if (index === 0) lines.push('Open the example site', 'Go to page 3');
      if (index === 1) lines.push('A needle in a haystack');
      if (index === 3) lines.push('The needle and another needle');
      const parts: { -readonly [K in keyof PageParts]: PageParts[K] } = {
        content: textContent(lines),
      };
      if (index === 0) {
        const web = builder.add(
          '<< /Type /Annot /Subtype /Link /Rect [72 678 260 698] /Border [0 0 0] ' +
            '/A << /S /URI /URI (https://example.com/) >> >>',
        );
        const internal = builder.add(
          `<< /Type /Annot /Subtype /Link /Rect [72 658 200 678] /Border [0 0 0] /Dest [${refs[2]} /XYZ 0 700 0] >>`,
        );
        parts.extra = `/Annots [${web} 0 R ${internal} 0 R]`;
      }
      return parts;
    },
    catalogExtra: (refs, builder) => {
      const first = builder.reserve();
      const second = builder.reserve();
      const child = builder.reserve();
      const root = builder.reserve();
      builder.set(
        first,
        `<< /Title (Chapter One) /Parent ${root} 0 R /Next ${second} 0 R /Dest [${refs[0]} /Fit] >>`,
      );
      builder.set(
        second,
        `<< /Title (Chapter Two) /Parent ${root} 0 R /Prev ${first} 0 R /First ${child} 0 R ` +
          `/Last ${child} 0 R /Count 1 /Dest [${refs[2]} /Fit] >>`,
      );
      builder.set(
        child,
        `<< /Title (Section Two A) /Parent ${second} 0 R /Dest [${refs[4]} /Fit] >>`,
      );
      builder.set(root, `<< /Type /Outlines /First ${first} 0 R /Last ${second} 0 R /Count 3 >>`);
      return `/Outlines ${root} 0 R /PageMode /UseOutlines`;
    },
  });
}

/** Every way a document can ask for JavaScript: open action, page action, link and a javascript: address. */
export function javascriptDocument(): Buffer {
  const script = "app.alert('script ran'); this.kdScriptRan = true;";
  return buildDocument({
    pageCount: 1,
    page: (_index, _refs, builder) => {
      const link = builder.add(
        '<< /Type /Annot /Subtype /Link /Rect [72 678 260 698] /Border [0 0 0] ' +
          `/A << /S /JavaScript /JS (${script}) >> >>`,
      );
      const address = builder.add(
        '<< /Type /Annot /Subtype /Link /Rect [72 650 260 670] /Border [0 0 0] ' +
          '/A << /S /URI /URI (javascript:alert\\(1\\)) >> >>',
      );
      return {
        content: textContent(['Scripts must not run', 'Script link', 'Address link']),
        extra: `/Annots [${link} 0 R ${address} 0 R] /AA << /O << /S /JavaScript /JS (${script}) >> >>`,
      };
    },
    catalogExtra: () => `/OpenAction << /S /JavaScript /JS (${script}) >>`,
  });
}

/** A launch action on open and on a link, plus a link to a local file. */
export function launchDocument(): Buffer {
  return buildDocument({
    pageCount: 1,
    page: (_index, _refs, builder) => {
      const launch = builder.add(
        '<< /Type /Annot /Subtype /Link /Rect [72 678 260 698] /Border [0 0 0] ' +
          '/A << /S /Launch /F (calc.exe) /Win << /F (cmd.exe) /P (/c calc) >> >> >>',
      );
      const file = builder.add(
        '<< /Type /Annot /Subtype /Link /Rect [72 650 260 670] /Border [0 0 0] ' +
          '/A << /S /URI /URI (file:///etc/hosts) >> >>',
      );
      return {
        content: textContent(['Launch actions must not run', 'Launch link', 'File link']),
        extra: `/Annots [${launch} 0 R ${file} 0 R]`,
      };
    },
    catalogExtra: () => '/OpenAction << /S /Launch /F (calc.exe) >>',
  });
}

/**
 * The shape of CVE-2024-4367: a font whose /FontMatrix holds a string with
 * script in it. An old pdf.js pasted it into generated code. The script sets
 * a global the test looks for.
 */
export function fontMatrixDocument(): Buffer {
  return buildDocument({
    pageCount: 1,
    fonts: (builder) => {
      const descriptor = builder.add(
        '<< /Type /FontDescriptor /FontName /Evil /Flags 32 /FontBBox [0 0 1000 1000] ' +
          '/ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>',
      );
      const evil = builder.add(
        '<< /Type /Font /Subtype /Type1 /BaseFont /Evil /FirstChar 32 /LastChar 32 /Widths [500] ' +
          `/FontDescriptor ${descriptor} 0 R ` +
          '/FontMatrix [1 2 3 4 5 (0\\); globalThis.kdFontMatrixRan = true; \\(0)] >>',
      );
      const plain = builder.add(HELVETICA);
      return `/Font << /F1 ${plain} 0 R /F2 ${evil} 0 R >>`;
    },
    page: () => ({
      content: `${textContent(['Font matrix script must not run'])}\nBT /F2 14 Tf 72 600 Td (Evil font text) Tj ET`,
    }),
  });
}

/** Japanese text in a font that is not embedded. The reader's character maps do the work. */
export function cjkDocument(): Buffer {
  return buildDocument({
    pageCount: 1,
    fonts: (builder) => {
      const cid = builder.reserve();
      const type0 = builder.add(
        `<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3-90ms-RKSJ-H /Encoding /90ms-RKSJ-H /DescendantFonts [${cid} 0 R] >>`,
      );
      const descriptor = builder.add(
        '<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [-123 -257 1001 910] ' +
          '/ItalicAngle 0 /Ascent 723 /Descent -241 /CapHeight 709 /StemV 69 >>',
      );
      builder.set(
        cid,
        '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 ' +
          '/CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> ' +
          `/FontDescriptor ${descriptor} 0 R /DW 1000 >>`,
      );
      return `/Font << /F1 ${type0} 0 R >>`;
    },
    // Shift JIS for the three characters meaning "Japanese language".
    page: () => ({ content: 'BT /F1 28 Tf 72 700 Td <93FA967B8CEA> Tj ET' }),
  });
}

/** Text in standard fonts that are not embedded. */
export function standardFontsDocument(): Buffer {
  return buildDocument({
    pageCount: 1,
    fonts: (builder) => {
      const times = builder.add('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>');
      const courier = builder.add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>');
      const helvetica = builder.add(HELVETICA);
      return `/Font << /F1 ${times} 0 R /F2 ${courier} 0 R /F3 ${helvetica} 0 R >>`;
    },
    page: () => ({
      content: [
        'BT /F1 18 Tf 72 700 Td (Times Roman text) Tj ET',
        'BT /F2 18 Tf 72 660 Td (Courier Bold text) Tj ET',
        'BT /F3 18 Tf 72 620 Td (Helvetica text) Tj ET',
      ].join('\n'),
    }),
  });
}

/** A page with a JPEG 2000 picture, which the reader decodes with its OpenJPEG decoder. */
export function jpxDocument(): Buffer {
  const image = Buffer.from(JPEG2000_BASE64, 'base64');
  return buildDocument({
    pageCount: 1,
    page: (_index, _refs, builder) => {
      const picture = builder.add(
        streamObject(
          '/Type /XObject /Subtype /Image /Width 16 /Height 16 /Filter /JPXDecode',
          image,
        ),
      );
      return {
        content: `${textContent(['JPEG 2000 picture'])}\nq 200 0 0 200 72 400 cm /Im1 Do Q`,
        resources: `/Font << /F1 ${builder.add(HELVETICA)} 0 R >> /XObject << /Im1 ${picture} 0 R >>`,
      };
    },
  });
}

/** Not a PDF a reader can open: a header, then bytes that follow no structure. */
export function damagedDocument(): Buffer {
  const noise = Buffer.alloc(2048);
  for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 31 + 7) & 0xff;
  return Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pa', 'latin1'), noise]);
}

/** The 1,000 page file for the speed and memory check. Each page has text and a drawing. */
export function longDocument(pageCount = 1000): Buffer {
  return buildDocument({
    pageCount,
    page: (index) => {
      const lines = Array.from(
        { length: 36 },
        (_unused, line) =>
          `Page ${index + 1} line ${line + 1}: the quick brown fox jumps over the lazy dog ${index * 36 + line}`,
      );
      const drawing = Array.from(
        { length: 12 },
        (_unused, n) =>
          `${0.1 * n} 0.4 0.8 rg ${72 + n * 40} 60 30 ${20 + ((index + n) % 5) * 10} re f`,
      ).join('\n');
      return { content: `${textContent(lines, { size: 11, y: 740, leading: 15 })}\n${drawing}` };
    },
  });
}

// ---- Encryption ----

const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');

function md5(...parts: Buffer[]): Buffer {
  const hash = createHash('md5');
  for (const part of parts) hash.update(part);
  return hash.digest();
}

/** RC4 is written out here because the platform's crypto may not offer it. */
function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Array.from({ length: 256 }, (_unused, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let k = 0; k < data.length; k += 1) {
    a = (a + 1) & 255;
    b = (b + state[a]!) & 255;
    [state[a], state[b]] = [state[b]!, state[a]!];
    out[k] = data[k]! ^ state[(state[a]! + state[b]!) & 255]!;
  }
  return out;
}

function padPassword(password: string): Buffer {
  return Buffer.concat([Buffer.from(password, 'latin1'), PAD]).subarray(0, 32);
}

/** A two page file with a 40 bit RC4 user password. */
export function encryptedDocument(userPassword: string): Buffer {
  const id = md5(Buffer.from('boafodesk-encrypted-fixture'));
  const owner = rc4(md5(padPassword('owner-secret')).subarray(0, 5), padPassword(userPassword));
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-4);
  const fileKey = md5(padPassword(userPassword), owner, permissions, id).subarray(0, 5);
  const user = rc4(fileKey, PAD);
  const objectKey = (objectNumber: number): Buffer =>
    md5(
      fileKey,
      Buffer.from([
        objectNumber & 255,
        (objectNumber >> 8) & 255,
        (objectNumber >> 16) & 255,
        0,
        0,
      ]),
    ).subarray(0, 10);
  let encryptNumber = 0;
  return buildDocument({
    pageCount: 2,
    page: (index) => ({
      content: textContent([`Encrypted page ${index + 1}`, 'The password opens this file']),
      transform: (data, objectNumber) => rc4(objectKey(objectNumber), data),
    }),
    catalogExtra: (_refs, builder) => {
      encryptNumber = builder.add(
        `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${user.toString('hex')}> /P -4 >>`,
      );
      return '';
    },
    trailerExtra: () =>
      `/Encrypt ${encryptNumber} 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>]`,
  });
}
