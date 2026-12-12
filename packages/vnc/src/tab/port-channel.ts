import '../novnc-types';
import type { RfbChannel } from '@novnc/novnc';
import { PORT_MAX_CHUNK } from '../shared/host-protocol';

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const isArrayBuffer = (value: unknown): value is ArrayBuffer =>
  Object.prototype.toString.call(value) === '[object ArrayBuffer]';

/**
 * A WebSocket-shaped object over the MessagePort of a VNC session, which is
 * what noVNC accepts in place of a URL. The port carries RFB bytes from the
 * bridge as ArrayBuffers and takes the client's bytes in chunks of at most
 * PORT_MAX_CHUNK. For each buffer handed to noVNC it sends back
 * `{ ack: byteLength }`, so the bridge knows how much the tab has taken.
 *
 * The port stays silent until open() is called. Call it after noVNC has
 * attached its handlers (a microtask after constructing the RFB object).
 */
export class PortChannel implements RfbChannel {
  binaryType = 'arraybuffer';
  protocol = '';
  readyState = CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;

  constructor(private readonly port: MessagePort) {}

  open(): void {
    if (this.readyState !== CONNECTING) return;
    this.readyState = OPEN;
    // Assigning onmessage also starts the port.
    this.port.onmessage = (event) => this.receive(event.data);
    this.port.onmessageerror = (event) => this.onerror?.(event);
    this.onopen?.({});
  }

  send(data: ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== OPEN) return;
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    // noVNC reuses the buffer it sends from, so each chunk is a copy. The copy
    // is not transferred: Electron's MessagePortMain gets a transferred
    // ArrayBuffer as null.
    for (let start = 0; start < bytes.length; start += PORT_MAX_CHUNK) {
      this.port.postMessage(bytes.slice(start, start + PORT_MAX_CHUNK).buffer);
    }
  }

  close(): void {
    if (this.readyState >= CLOSING) return;
    this.readyState = CLOSING;
    this.port.onmessage = null;
    this.port.onmessageerror = null;
    this.port.close();
    queueMicrotask(() => {
      this.readyState = CLOSED;
      this.onclose?.({});
    });
  }

  private receive(data: unknown): void {
    if (this.readyState !== OPEN || !isArrayBuffer(data)) return;
    const size = data.byteLength;
    try {
      this.onmessage?.({ data });
    } catch (error) {
      // noVNC stopped partway through the server's bytes (for example a
      // desktop over the size cap), so its state can no longer be trusted.
      // Closing the port ends the session and noVNC reports the disconnect.
      this.onerror?.(error);
      this.close();
      return;
    }
    if (size > 0 && this.readyState === OPEN) this.port.postMessage({ ack: size });
  }
}
