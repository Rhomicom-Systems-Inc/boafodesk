import { describe, expect, it } from 'vitest';
import type { VncSessionOptions } from '@boafodesk/contracts';
import {
  ClientFilter,
  EXTENDED_CLIPBOARD_ENCODING,
  EXTENDED_MOUSE_BUTTONS_ENCODING,
  FilterError,
  MAX_CUT_TEXT,
  messageSize,
} from './filter';

const control: VncSessionOptions = { viewOnly: false, clipboardToServer: true };

function filterWith(initial: VncSessionOptions): {
  filter: ClientFilter;
  options: VncSessionOptions;
} {
  const options = { ...initial };
  return { filter: new ClientFilter(() => options), options };
}

const keyEvent = (down: boolean, key: number): Buffer => {
  const b = Buffer.alloc(8);
  b[0] = 4;
  b[1] = down ? 1 : 0;
  b.writeUInt32BE(key, 4);
  return b;
};
const pointerEvent = (mask: number, x: number, y: number): Buffer => {
  const b = Buffer.alloc(6);
  b[0] = 5;
  b[1] = mask;
  b.writeUInt16BE(x, 2);
  b.writeUInt16BE(y, 4);
  return b;
};
const cutText = (text: string): Buffer => {
  const body = Buffer.from(text, 'latin1');
  const b = Buffer.alloc(8);
  b[0] = 6;
  b.writeInt32BE(body.length, 4);
  return Buffer.concat([b, body]);
};
const qemuKey = (down: boolean, keysym: number, keycode: number): Buffer => {
  const b = Buffer.alloc(12);
  b[0] = 255;
  b.writeUInt16BE(down ? 1 : 0, 2);
  b.writeUInt32BE(keysym, 4);
  b.writeUInt32BE(keycode, 8);
  return b;
};
const setEncodings = (encodings: number[]): Buffer => {
  const b = Buffer.alloc(4 + 4 * encodings.length);
  b[0] = 2;
  b.writeUInt16BE(encodings.length, 2);
  encodings.forEach((e, i) => b.writeInt32BE(e, 4 + 4 * i));
  return b;
};
const updateRequest = (): Buffer => Buffer.from([3, 1, 0, 0, 0, 0, 0, 10, 0, 10]);
const encodingsOf = (b: Buffer): number[] => {
  const out: number[] = [];
  for (let i = 4; i < b.length; i += 4) out.push(b.readInt32BE(i));
  return out;
};

describe('messageSize', () => {
  it('frames every supported client message', () => {
    expect(messageSize(Buffer.alloc(20))).toBe(20);
    expect(messageSize(setEncodings([0, 1, 7]))).toBe(16);
    expect(messageSize(updateRequest())).toBe(10);
    expect(messageSize(keyEvent(true, 65))).toBe(8);
    expect(messageSize(pointerEvent(1, 3, 4))).toBe(6);
    expect(messageSize(cutText('hello'))).toBe(13);
    expect(messageSize(Buffer.from([150, 1, 0, 0, 0, 0, 0, 1, 0, 1]))).toBe(10);
    const fence = Buffer.concat([Buffer.from([248, 0, 0, 0, 0, 0, 0, 1, 3]), Buffer.alloc(3)]);
    expect(messageSize(fence)).toBe(12);
    expect(messageSize(Buffer.from([250, 0, 1, 2]))).toBe(4);
    const desktop = Buffer.concat([Buffer.from([251, 0, 0, 10, 0, 10, 2, 0]), Buffer.alloc(32)]);
    expect(messageSize(desktop)).toBe(40);
    expect(messageSize(qemuKey(true, 1, 2))).toBe(12);
  });

  it('frames negative (extended) clipboard lengths by their absolute value', () => {
    const b = Buffer.alloc(12);
    b[0] = 6;
    b.writeInt32BE(-4, 4);
    expect(messageSize(b)).toBe(12);
  });

  it('waits for whole messages', () => {
    expect(messageSize(Buffer.alloc(0))).toBeNull();
    expect(messageSize(Buffer.from([2, 0]))).toBeNull();
    expect(messageSize(setEncodings([1, 2]).subarray(0, 8))).toBeNull();
    expect(messageSize(cutText('abc').subarray(0, 9))).toBeNull();
    expect(messageSize(Buffer.from([255]))).toBeNull();
  });

  it('refuses unknown types and counts over their caps', () => {
    expect(() => messageSize(Buffer.from([7]))).toThrow(FilterError);
    expect(() => messageSize(Buffer.from([1]))).toThrow(FilterError);
    expect(() => messageSize(Buffer.from([2, 0, 0, 65]))).toThrow(FilterError);
    const big = Buffer.alloc(8);
    big[0] = 6;
    big.writeInt32BE(MAX_CUT_TEXT + 1, 4);
    expect(() => messageSize(big)).toThrow(FilterError);
    big.writeInt32BE(-(MAX_CUT_TEXT + 1), 4);
    expect(() => messageSize(big)).toThrow(FilterError);
    big.writeInt32BE(-0x80000000, 4);
    expect(() => messageSize(big)).toThrow(FilterError);
    expect(() => messageSize(Buffer.from([248, 0, 0, 0, 0, 0, 0, 0, 65]))).toThrow(FilterError);
    expect(() => messageSize(Buffer.from([251, 0, 0, 1, 0, 1, 17, 0]))).toThrow(FilterError);
    expect(() => messageSize(Buffer.from([255, 1]))).toThrow(FilterError);
  });
});

describe('ClientFilter', () => {
  it('passes everything in control mode, even split across chunks', () => {
    const { filter } = filterWith(control);
    const stream = Buffer.concat([
      updateRequest(),
      keyEvent(true, 65),
      pointerEvent(1, 5, 6),
      cutText('hi'),
    ]);
    const out: Buffer[] = [];
    for (let i = 0; i < stream.length; i += 3) out.push(filter.push(stream.subarray(i, i + 3)));
    expect(Buffer.concat(out).equals(stream)).toBe(true);
  });

  it('drops input and clipboard while view-only', () => {
    const { filter } = filterWith({ viewOnly: true, clipboardToServer: true });
    const out = filter.push(
      Buffer.concat([
        keyEvent(true, 65),
        pointerEvent(1, 5, 6),
        cutText('secret'),
        qemuKey(true, 1, 2),
        Buffer.from([250, 0, 1, 2]),
        Buffer.from([251, 0, 0, 10, 0, 10, 0, 0]),
        updateRequest(),
      ]),
    );
    expect(out.equals(updateRequest())).toBe(true);
  });

  it('drops ClientCutText while sending the clipboard is off', () => {
    const { filter } = filterWith({ viewOnly: false, clipboardToServer: false });
    const out = filter.push(Buffer.concat([cutText('secret'), keyEvent(true, 1)]));
    expect(out.equals(keyEvent(true, 1))).toBe(true);
  });

  it('always strips extended mouse buttons and strips the extended clipboard while off', () => {
    const list = [7, EXTENDED_MOUSE_BUTTONS_ENCODING, EXTENDED_CLIPBOARD_ENCODING, 0];
    const { filter, options } = filterWith({ viewOnly: false, clipboardToServer: false });
    const off = filter.push(setEncodings(list));
    expect(encodingsOf(off)).toEqual([7, 0]);
    expect(off.readUInt16BE(2)).toBe(2);
    options.clipboardToServer = true;
    expect(encodingsOf(filter.push(setEncodings(list)))).toEqual([
      7,
      EXTENDED_CLIPBOARD_ENCODING,
      0,
    ]);
    options.viewOnly = true;
    expect(encodingsOf(filter.push(setEncodings(list)))).toEqual([7, 0]);
  });

  it('releases held keys and the mouse', () => {
    const { filter } = filterWith(control);
    filter.push(
      Buffer.concat([
        keyEvent(true, 65),
        keyEvent(true, 66),
        keyEvent(false, 65),
        qemuKey(true, 0xffe1, 42),
        pointerEvent(1, 100, 200),
      ]),
    );
    const release = filter.release();
    expect(
      release.equals(
        Buffer.concat([keyEvent(false, 66), qemuKey(false, 0xffe1, 42), pointerEvent(0, 100, 200)]),
      ),
    ).toBe(true);
    expect(filter.release().length).toBe(6);
  });

  it('releases nothing when nothing was pressed', () => {
    const { filter } = filterWith(control);
    expect(filter.release().length).toBe(0);
  });

  it('throws on an unknown message type', () => {
    const { filter } = filterWith(control);
    expect(() => filter.push(Buffer.concat([updateRequest(), Buffer.from([9, 9, 9])]))).toThrow(
      FilterError,
    );
  });
});
