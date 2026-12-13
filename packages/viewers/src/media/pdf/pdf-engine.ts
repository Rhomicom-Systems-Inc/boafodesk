import type * as PdfjsNamespace from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import PdfWorkerConstructor from 'pdfjs-dist/build/pdf.worker.mjs?worker';
import type { BoafodeskApi } from '@boafodesk/contracts';
import { createAssetFactory, PDF_ASSET_BASE } from './pdf-assets';
import { PdfReadError, readSlice, readWholeFile } from './pdf-source';

export type Pdfjs = typeof PdfjsNamespace;

/** How the file reaches pdf.js: all at once, or in ranges as pdf.js asks for them. */
export type PdfLoadMode = 'whole' | 'range';

/** One range read asks for at most this much, which keeps IPC calls few. */
const RANGE_CHUNK = 1024 * 1024;
/** The first slice, handed to pdf.js with the length so it can start without asking. */
const RANGE_INITIAL = 1024 * 1024;
/** Largest image pdf.js decodes, in pixels. A bigger one is skipped, not drawn. */
const MAX_IMAGE_PIXELS = 100_000_000;

let library: Promise<Pdfjs> | null = null;

/** Loads pdf.js on the first PDF tab, so the code stays out of the window's start. */
export function loadPdfjs(): Promise<Pdfjs> {
  library ??= import('pdfjs-dist');
  return library;
}

export interface PdfPasswordRequest {
  /** `needed` the first time, `incorrect` after a wrong answer. */
  readonly reason: 'needed' | 'incorrect';
}

export interface OpenPdfOptions {
  readonly lib: Pdfjs;
  readonly api: () => BoafodeskApi;
  readonly path: string;
  readonly mode: PdfLoadMode;
  /** Asks the user. Resolves with the password, or null if they gave up. Never stored. */
  readonly askPassword: (request: PdfPasswordRequest) => Promise<string | null>;
  /** The file changed while pdf.js was still reading it by range, or a range read failed. */
  readonly onReadFailure: (error: unknown) => void;
}

export interface OpenedPdf {
  readonly doc: PDFDocumentProxy;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface PdfLoad {
  readonly promise: Promise<OpenedPdf>;
  /** Stops loading, ends the worker and frees the document. Safe to call twice. */
  destroy(): Promise<void>;
}

/**
 * Opens a PDF with its own worker thread. The worker is built from the file
 * pdf.js ships and starts from the app's own files, so no fake worker on the
 * window's thread can take its place: if the worker cannot start, loading
 * fails with an error. Scripts in the document never run: `isEvalSupported` is
 * off, no scripting manager exists, and the file that runs them (pdf.sandbox)
 * is not in the app.
 */
export function openPdf(options: OpenPdfOptions): PdfLoad {
  const { lib, api, path, mode } = options;
  const worker = new PdfWorkerConstructor({ name: 'pdfjs' });
  const pdfWorker = lib.PDFWorker.create({ port: worker, verbosity: lib.VerbosityLevel.ERRORS });
  let task: ReturnType<Pdfjs['getDocument']> | null = null;
  let destroyed = false;

  const destroy = async (): Promise<void> => {
    if (destroyed) return;
    destroyed = true;
    try {
      await task?.destroy();
    } finally {
      pdfWorker.destroy();
      // A worker given to PDFWorker as a port is not ended by it.
      worker.terminate();
    }
  };

  const promise = (async (): Promise<OpenedPdf> => {
    const workerFailed = new Promise<never>((_resolve, reject) => {
      worker.addEventListener('error', (event) => {
        reject(new Error(`The PDF worker could not start: ${event.message || 'unknown error'}`));
      });
    });
    const common = {
      worker: pdfWorker,
      verbosity: lib.VerbosityLevel.ERRORS,
      isEvalSupported: false,
      useWorkerFetch: false,
      useSystemFonts: false,
      BinaryDataFactory: createAssetFactory(api),
      cMapUrl: PDF_ASSET_BASE,
      cMapPacked: true,
      standardFontDataUrl: PDF_ASSET_BASE,
      wasmUrl: PDF_ASSET_BASE,
      disableWorkerRendering: true,
      // GPU-backed canvases keep page pixels out of the renderer's own memory.
      enableHWA: true,
      maxImageSize: MAX_IMAGE_PIXELS,
    };
    let source: { size: number; mtimeMs: number; init: Record<string, unknown> };
    if (mode === 'whole') {
      const whole = await readWholeFile(api(), path);
      source = { size: whole.size, mtimeMs: whole.mtimeMs, init: { data: whole.data } };
    } else {
      const first = await readSlice(api(), path, 0, RANGE_INITIAL);
      const transport = createRangeTransport(
        lib,
        api(),
        path,
        first.size,
        first.mtimeMs,
        first.data,
        options.onReadFailure,
      );
      source = {
        size: first.size,
        mtimeMs: first.mtimeMs,
        init: {
          range: transport,
          length: first.size,
          rangeChunkSize: RANGE_CHUNK,
          disableAutoFetch: true,
          disableStream: true,
        },
      };
    }
    if (destroyed) throw new Error('The tab was closed.');
    task = lib.getDocument({ ...common, ...source.init });
    task.onPassword = (update: (password: string) => void, reason: number) => {
      void options
        .askPassword({
          reason: reason === lib.PasswordResponses.INCORRECT_PASSWORD ? 'incorrect' : 'needed',
        })
        .then(
          (password) => {
            if (password === null) void destroy();
            else update(password);
          },
          () => void destroy(),
        );
    };
    const doc = await Promise.race([task.promise, workerFailed]);
    return { doc, size: source.size, mtimeMs: source.mtimeMs };
  })();
  // A failed load is reported through `promise`. Without this, closing the tab
  // first would leave it as an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, destroy };
}

/** Pdf.js asks for byte ranges of a file with no stream. Each is one or more IPC reads. */
function createRangeTransport(
  lib: Pdfjs,
  api: BoafodeskApi,
  path: string,
  size: number,
  mtimeMs: number,
  initial: Uint8Array,
  onFailure: (error: unknown) => void,
): PdfjsNamespace.PDFDataRangeTransport {
  class AppRangeTransport extends lib.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number): void {
      void this.read(begin, Math.min(end, size));
    }

    private async read(begin: number, end: number): Promise<void> {
      try {
        let offset = begin;
        while (offset < end) {
          const slice = await readSlice(api, path, offset, end - offset);
          if (slice.size !== size || slice.mtimeMs !== mtimeMs || slice.data.length === 0) {
            throw new PdfReadError('changed');
          }
          this.onDataRange(offset, slice.data);
          offset += slice.data.length;
        }
      } catch (error) {
        onFailure(error);
      }
    }
  }
  return new AppRangeTransport(size, initial.length > 0 ? initial : null);
}
