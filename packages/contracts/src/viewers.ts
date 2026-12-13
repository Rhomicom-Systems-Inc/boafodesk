import { z } from 'zod';

/**
 * File viewers (M5.9): image, PDF and static HTML preview tabs. See plan
 * section 4, "File viewers", and decision records 0029 and 0030.
 */

export const IMAGE_KIND_ID = 'image';
export const PDF_KIND_ID = 'pdf';
export const HTML_PREVIEW_KIND_ID = 'html-preview';

/** Same as the `kd-file:` scheme's cap. */
export const IMAGE_VIEW_MAX_BYTES = 64 * 1024 * 1024;
export const PDF_VIEW_MAX_BYTES = 256 * 1024 * 1024;
export const HTML_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

/** Raster types the image viewer opens by default. SVG opens there only through Open with or Preview. */
export const IMAGE_VIEW_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'bmp',
  'ico',
] as const;
export const PDF_VIEW_EXTENSIONS = ['pdf'] as const;
export const HTML_PREVIEW_EXTENSIONS = ['html', 'htm'] as const;
/** Types the code editor shows a Preview button for. */
export const PREVIEWABLE_EXTENSIONS = ['html', 'htm', 'svg'] as const;

/** The scheme the HTML preview is served from: `kd-preview://<token>/<name>`. */
export const PREVIEW_SCHEME = 'kd-preview';

/** 32 random bytes as lower-case hex, in the host part of the preview URL. */
export const previewTokenSchema = z.string().regex(/^[0-9a-f]{64}$/);
export type PreviewToken = z.infer<typeof previewTokenSchema>;

/** Largest slice one `viewer:pdf:read` call returns. */
export const PDF_READ_CHUNK_MAX = 16 * 1024 * 1024;

const tabId = z.string().min(1).max(128);
const absPath = z.string().min(1).max(4096);

/** Init for a new viewer tab, passed to its kind's create(). Every viewer takes at least this. */
export const viewerInitSchema = z.object({ path: absPath });
export type ViewerInit = z.infer<typeof viewerInitSchema>;

export const pdfReadRequestSchema = z.object({
  path: absPath,
  offset: z.number().int().nonnegative(),
  length: z.number().int().positive().max(PDF_READ_CHUNK_MAX),
});

/**
 * A slice of a PDF file. `data` is shorter than asked only at the end of the
 * file. `size` and `mtimeMs` let the tab notice that the file changed between
 * reads and start again.
 */
export const pdfReadResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    data: z.instanceof(Uint8Array),
    size: z.number().int().nonnegative(),
    mtimeMs: z.number(),
  }),
  z.object({ ok: z.literal(false), reason: z.enum(['missing', 'too-large', 'not-pdf']) }),
]);
export type PdfReadResult = z.infer<typeof pdfReadResultSchema>;

export const previewOpenRequestSchema = z.object({
  tabId,
  path: absPath,
  /** Adds `https:` to img-src, style-src and font-src for this token. */
  allowRemote: z.boolean(),
});

/**
 * A new token for the tab. Any earlier token of the same tab in the same
 * window is forgotten. `scope` says what the token serves: `folder` when the
 * file is inside a project or granted folder (the file plus HTML, CSS, image
 * and font files below its folder), `file` when it was opened alone.
 */
export const previewOpenResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    /** The exact URL the frame may load: `kd-preview://<token>/<name>`. */
    url: z.string().min(1).max(8192),
    scope: z.enum(['folder', 'file']),
  }),
  z.object({ ok: z.literal(false), reason: z.enum(['missing', 'too-large', 'not-html']) }),
]);
export type PreviewOpenResult = z.infer<typeof previewOpenResultSchema>;

/**
 * A data file pdf.js needs, shipped with the app: a character map
 * (`cmaps/`), a standard font (`standard_fonts/`) or a WebAssembly image
 * decoder (`wasm/`). For pages loaded from `file:`, where pdf.js cannot fetch
 * them by URL. Main serves only names that match `PDF_ASSET_NAME` from the
 * folder of that kind, never a path.
 */
export const PDF_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const pdfAssetRequestSchema = z.object({
  kind: z.enum(['cmap', 'font', 'wasm']),
  name: z.string().regex(PDF_ASSET_NAME),
});
export const pdfAssetResultSchema = z.object({ data: z.instanceof(Uint8Array) }).nullable();

/** Most live preview tokens one window may hold. Opening one more fails. */
export const PREVIEW_TOKENS_PER_WINDOW_MAX = 256;

/**
 * Main cancelled a navigation of a preview frame to an http, https or mailto
 * URL. The tab offers it with an Open in browser button. Nothing opens
 * without that click.
 */
export const previewBlockedNavigationSchema = z.object({
  tabId,
  url: z.string().min(1).max(8192),
});
