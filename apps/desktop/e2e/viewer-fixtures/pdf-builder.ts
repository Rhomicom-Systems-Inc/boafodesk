/**
 * A small PDF writer for tests. It builds files at test time from plain
 * objects, so the fixtures are readable here and no binary blobs are checked in.
 */
export class PdfBuilder {
  private readonly bodies: Buffer[] = [];

  /** The number the next object will get. */
  next(): number {
    return this.bodies.length + 1;
  }

  /** Adds an object and returns its number. */
  add(body: string | Buffer): number {
    this.bodies.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
    return this.bodies.length;
  }

  /** Takes a number now and fills the object in later, for objects that point at each other. */
  reserve(): number {
    return this.add('null');
  }

  set(num: number, body: string | Buffer): void {
    this.bodies[num - 1] = Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1');
  }

  build(rootNum: number, trailerExtra = ''): Buffer {
    const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    let offset = parts[0]!.length;
    const offsets: number[] = [];
    this.bodies.forEach((body, index) => {
      offsets.push(offset);
      const chunk = Buffer.concat([
        Buffer.from(`${index + 1} 0 obj\n`, 'latin1'),
        body,
        Buffer.from('\nendobj\n', 'latin1'),
      ]);
      parts.push(chunk);
      offset += chunk.length;
    });
    const count = this.bodies.length + 1;
    const xref = [
      `xref\n0 ${count}\n`,
      '0000000000 65535 f \n',
      ...offsets.map((value) => `${String(value).padStart(10, '0')} 00000 n \n`),
      `trailer\n<< /Size ${count} /Root ${rootNum} 0 R ${trailerExtra} >>\nstartxref\n${offset}\n%%EOF\n`,
    ].join('');
    parts.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(parts);
  }
}

/** An object that is a stream: its dictionary entries, then the bytes. */
export function streamObject(dictionary: string, data: Buffer | string): Buffer {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
  return Buffer.concat([
    Buffer.from(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`, 'latin1'),
    bytes,
    Buffer.from('\nendstream', 'latin1'),
  ]);
}

export function escapeText(text: string): string {
  return text.replace(/[\\()]/g, (char) => `\\${char}`);
}

/** Page content that writes lines of text from the top left. */
export function textContent(
  lines: readonly string[],
  options: { font?: string; size?: number; x?: number; y?: number; leading?: number } = {},
): string {
  const { font = 'F1', size = 14, x = 72, y = 720, leading = 20 } = options;
  const shown = lines.map((line) => `(${escapeText(line)}) Tj T*`).join('\n');
  return `BT /${font} ${size} Tf ${x} ${y} Td ${leading} TL\n${shown}\nET`;
}

export const LETTER = '[0 0 612 792]';
