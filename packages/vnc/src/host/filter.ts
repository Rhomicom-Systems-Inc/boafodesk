import type { VncSessionOptions } from '@boafodesk/contracts';

/** Pseudo-encoding noVNC asks for to get extra mouse buttons. Always removed. */
export const EXTENDED_MOUSE_BUTTONS_ENCODING = -316;
/** Pseudo-encoding 0xc0a1e5ce: the extended clipboard. Removed while the clipboard is off. */
export const EXTENDED_CLIPBOARD_ENCODING = -1063131698;

/** Most encodings a SetEncodings message may list. */
export const MAX_ENCODINGS = 64;
/** Largest ClientCutText payload passed on. */
export const MAX_CUT_TEXT = 1024 * 1024;
/** Largest Fence payload (the protocol's own limit). */
export const MAX_FENCE_PAYLOAD = 64;
/** Most screens a SetDesktopSize message may list. */
export const MAX_SCREENS = 16;

/** A client message the filter cannot frame or must not pass on. The session ends. */
export class FilterError extends Error {}

/** Message types whose effect reaches the remote desktop's input. Dropped while view-only. */
const INPUT_TYPES = new Set([4, 5, 6, 250, 251, 255]);

/**
 * Frames the RFB client stream (noVNC to server) message by message and
 * passes on only whole messages that the session options allow. This is
 * where view-only and the clipboard setting are enforced.
 *
 * The extended clipboard pseudo-encoding is removed from SetEncodings while
 * sending the clipboard is off or the session is view-only. noVNC sends SetEncodings once after the
 * handshake, so turning the clipboard on or off changes the pseudo-encoding
 * only from noVNC's next SetEncodings. ClientCutText is dropped at once while
 * the clipboard is off, whatever the server was told.
 */
export class ClientFilter {
  private pending: Buffer = Buffer.alloc(0);
  /** Keys held down on the server, with the message that releases each. */
  private readonly held = new Map<string, Buffer>();
  private pointer: { x: number; y: number } | null = null;

  constructor(private readonly options: () => VncSessionOptions) {}

  /** Takes client bytes and returns what may go to the server. Throws FilterError. */
  push(chunk: Uint8Array): Buffer {
    this.pending =
      this.pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.pending, chunk]);
    const out: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const rest = this.pending.subarray(offset);
      const size = messageSize(rest);
      if (size === null) break;
      const passed = this.pass(rest.subarray(0, size));
      if (passed !== null) out.push(passed);
      offset += size;
    }
    this.pending = Buffer.from(this.pending.subarray(offset));
    return Buffer.concat(out);
  }

  /**
   * Messages that release every key held down and every mouse button, for
   * switching to view-only. Clears what the filter tracks.
   */
  release(): Buffer {
    const out = [...this.held.values()];
    this.held.clear();
    if (this.pointer !== null) out.push(pointerEvent(0, this.pointer.x, this.pointer.y));
    return Buffer.concat(out);
  }

  /** Returns the message to pass on (a copy, possibly rewritten), or null to drop it. */
  private pass(message: Buffer): Buffer | null {
    const type = message[0]!;
    const { viewOnly, clipboardToServer } = this.options();
    if (viewOnly && INPUT_TYPES.has(type)) return null;
    if (type === 6 && !clipboardToServer) return null;
    if (type === 2) return setEncodings(message, clipboardToServer && !viewOnly);
    if (type === 4) this.trackKey(`k:${message.readUInt32BE(4)}`, message[1] !== 0, message);
    if (type === 255) {
      const id = `q:${message.readUInt32BE(4)}:${message.readUInt32BE(8)}`;
      this.trackKey(id, message.readUInt16BE(2) !== 0, message);
    }
    if (type === 5) this.pointer = { x: message.readUInt16BE(2), y: message.readUInt16BE(4) };
    return Buffer.from(message);
  }

  private trackKey(id: string, down: boolean, message: Buffer): void {
    if (!down) {
      this.held.delete(id);
      return;
    }
    const release = Buffer.from(message);
    if (release[0] === 4) release[1] = 0;
    else release.writeUInt16BE(0, 2);
    this.held.set(id, release);
  }
}

function pointerEvent(mask: number, x: number, y: number): Buffer {
  const message = Buffer.alloc(6);
  message[0] = 5;
  message[1] = mask;
  message.writeUInt16BE(x, 2);
  message.writeUInt16BE(y, 4);
  return message;
}

function setEncodings(message: Buffer, clipboard: boolean): Buffer {
  const kept: number[] = [];
  for (let offset = 4; offset < message.length; offset += 4) {
    const encoding = message.readInt32BE(offset);
    if (encoding === EXTENDED_MOUSE_BUTTONS_ENCODING) continue;
    if (encoding === EXTENDED_CLIPBOARD_ENCODING && !clipboard) continue;
    kept.push(encoding);
  }
  const out = Buffer.alloc(4 + kept.length * 4);
  out[0] = 2;
  out.writeUInt16BE(kept.length, 2);
  kept.forEach((encoding, i) => out.writeInt32BE(encoding, 4 + i * 4));
  return out;
}

/**
 * The size of the client message at the start of `bytes`, or null when more
 * bytes are needed to know it or to hold it whole. Throws FilterError for a
 * message type it does not know or a count over its cap.
 */
export function messageSize(bytes: Buffer): number | null {
  if (bytes.length < 1) return null;
  const type = bytes[0]!;
  let size: number;
  switch (type) {
    case 0:
      size = 20;
      break;
    case 2: {
      if (bytes.length < 4) return null;
      const count = bytes.readUInt16BE(2);
      if (count > MAX_ENCODINGS) throw new FilterError('Too many encodings');
      size = 4 + 4 * count;
      break;
    }
    case 3:
      size = 10;
      break;
    case 4:
      size = 8;
      break;
    case 5:
      size = 6;
      break;
    case 6: {
      if (bytes.length < 8) return null;
      // Negative: an extended clipboard message of that many bytes.
      const length = Math.abs(bytes.readInt32BE(4));
      if (length > MAX_CUT_TEXT) throw new FilterError('Clipboard text too long');
      size = 8 + length;
      break;
    }
    case 150:
      size = 10;
      break;
    case 248: {
      if (bytes.length < 9) return null;
      const length = bytes[8]!;
      if (length > MAX_FENCE_PAYLOAD) throw new FilterError('Fence payload too long');
      size = 9 + length;
      break;
    }
    case 250:
      size = 4;
      break;
    case 251: {
      if (bytes.length < 8) return null;
      const screens = bytes[6]!;
      if (screens > MAX_SCREENS) throw new FilterError('Too many screens');
      size = 8 + 16 * screens;
      break;
    }
    case 255:
      if (bytes.length < 2) return null;
      if (bytes[1] !== 0) throw new FilterError('Unsupported QEMU message');
      size = 12;
      break;
    default:
      throw new FilterError(`Unknown client message type ${type}`);
  }
  return bytes.length >= size ? size : null;
}
