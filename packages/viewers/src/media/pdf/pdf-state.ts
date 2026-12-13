import { z } from 'zod';
import { viewerInitSchema } from '@boafodesk/contracts';

export const PDF_MIN_ZOOM = 0.1;
export const PDF_MAX_ZOOM = 8;

/**
 * A tab of the PDF viewer: the file, the zoom, and the place the top of the
 * window shows (a page and how far down it). The place is kept as a page and
 * a fraction, not as pixels, because the pixels depend on the zoom and on
 * the size of each page. A password is never part of the state.
 */
export const pdfStateSchema = viewerInitSchema.extend({
  zoomMode: z.enum(['fit-width', 'fit-page', 'custom']).default('fit-width'),
  /** 1 is 100%. Used when `zoomMode` is `custom`, and remembered for the fit modes. */
  zoom: z.number().min(PDF_MIN_ZOOM).max(PDF_MAX_ZOOM).default(1),
  /** 1-based page at the top of the window. */
  page: z.number().int().positive().default(1),
  /** How far down that page the top of the window is, 0 to 1. */
  top: z.number().min(0).max(1).default(0),
});
export type PdfState = z.infer<typeof pdfStateSchema>;

export function createPdfState(init: Partial<PdfState> = {}): PdfState {
  return pdfStateSchema.parse(init);
}

export function restorePdfState(saved: unknown): PdfState {
  return pdfStateSchema.parse(saved);
}
