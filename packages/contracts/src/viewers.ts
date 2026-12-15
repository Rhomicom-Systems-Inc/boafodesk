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

// ---- Tree and binary views (M5.16) ----
// See plan section 4, "Tree and binary views", and decision record 0033.

export const TREE_KIND_ID = 'tree';
export const BINARY_KIND_ID = 'binary';

/** XML types the tree opens. Below the code editor, so they open in the editor by default. */
export const TREE_XML_EXTENSIONS = [
  'xml',
  'xsd',
  'xsl',
  'xslt',
  'wsdl',
  'rss',
  'atom',
  'plist',
  'svg',
] as const;
/** JSON types the tree opens. `jsonc` allows comments and trailing commas, the others do not. */
export const TREE_JSON_EXTENSIONS = ['json', 'jsonc', 'geojson', 'webmanifest', 'har'] as const;
/** Types the code editor shows a Tree button for. */
export const TREE_EXTENSIONS = [...TREE_XML_EXTENSIONS, ...TREE_JSON_EXTENSIONS] as const;

/** The tree's file handler limit. A larger file falls through to the code editor. */
export const TREE_VIEW_MAX_BYTES = 50 * 1024 * 1024;
/** Past this many nodes the tree stops and says the file is too large for it. */
export const TREE_VIEW_MAX_NODES = 2_000_000;
/**
 * The node limit for XML, lower than TREE_VIEW_MAX_NODES because the parser
 * builds a whole DOM first. In the spike a dense 49 MB XML file took the
 * renderer to 1.5 GB at 1.87 million nodes and to 1.02 GB at 950,000 nodes,
 * against the 1 GB mark, so the limit leaves room below that.
 */
export const TREE_VIEW_MAX_XML_NODES = 750_000;

/** Largest slice one `viewer:bytes:read` call returns. */
export const BYTES_READ_MAX = 1024 * 1024;
/** Longest search pattern, in bytes after encoding. */
export const BINARY_SEARCH_PATTERN_MAX = 1024;
/** Largest selection the binary view copies. */
export const BINARY_COPY_MAX = 1024 * 1024;

/**
 * Encodings the binary view's Text mode decodes with `TextDecoder` and
 * search encodes with `iconv-lite`. Only UTF-8, UTF-16 and single-byte
 * encodings, since a page read at any offset cannot find where a character
 * of a multi-byte encoding such as Shift_JIS starts (record 0033, row 9).
 * `iso-8859-1` is left out because `TextDecoder` reads it as windows-1252.
 */
export const BINARY_TEXT_ENCODINGS = [
  'utf-8',
  'utf-16le',
  'utf-16be',
  'windows-1252',
  'windows-1250',
  'windows-1251',
  'windows-1253',
  'windows-1254',
  'windows-1255',
  'windows-1256',
  'windows-1257',
  'windows-1258',
  'iso-8859-2',
  'iso-8859-5',
  'iso-8859-7',
  'iso-8859-15',
  'koi8-r',
  'koi8-u',
  'ibm866',
  'macintosh',
] as const;
export const binaryTextEncodingSchema = z.enum(BINARY_TEXT_ENCODINGS);
export type BinaryTextEncoding = z.infer<typeof binaryTextEncodingSchema>;

/** A byte offset into a file. Whole numbers up to 2^53 - 1 cover any file size. */
const byteOffset = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const bytesReadRequestSchema = z.object({
  path: absPath,
  offset: byteOffset,
  length: z.number().int().positive().max(BYTES_READ_MAX),
});

/**
 * A slice of any granted regular file. `data` is shorter than asked only at
 * the end of the file, and empty for an offset at or past the end. `size`
 * and `mtimeMs` let the tab notice that the file changed between reads.
 * `not-file` is a directory, device file, named pipe or socket.
 */
export const bytesReadResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    data: z.instanceof(Uint8Array),
    size: z.number().int().nonnegative(),
    mtimeMs: z.number(),
  }),
  z.object({ ok: z.literal(false), reason: z.enum(['missing', 'not-file']) }),
]);
export type BytesReadResult = z.infer<typeof bytesReadResultSchema>;

export const binarySearchIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

/** Hex bytes, or text main encodes in `encoding` with iconv-lite. */
export const binarySearchPatternSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('hex'),
    bytes: z
      .instanceof(Uint8Array)
      .refine((b) => b.length >= 1 && b.length <= BINARY_SEARCH_PATTERN_MAX),
  }),
  z.object({
    kind: z.literal('text'),
    text: z.string().min(1).max(BINARY_SEARCH_PATTERN_MAX),
    encoding: binaryTextEncodingSchema,
  }),
]);
export type BinarySearchPattern = z.infer<typeof binarySearchPatternSchema>;

export const binarySearchStartSchema = z.object({
  /** Made by the renderer with crypto.randomUUID(), so it can listen before it starts. */
  searchId: binarySearchIdSchema,
  tabId,
  path: absPath,
  /** First offset a match may start at. */
  from: byteOffset,
  pattern: binarySearchPatternSchema,
});

/**
 * Why a search could not start or stopped early. `pattern-too-long` is a text
 * pattern over BINARY_SEARCH_PATTERN_MAX bytes once encoded.
 */
export const binarySearchFailureSchema = z.enum(['missing', 'not-file', 'pattern-too-long']);

export const binarySearchEventSchema = z.object({
  searchId: binarySearchIdSchema,
  event: z.discriminatedUnion('type', [
    /** How far the search has read, sent at most a few times a second. */
    z.object({ type: z.literal('progress'), scanned: byteOffset, size: byteOffset }),
    /** The last event of a search. `offset` is null when nothing was found from `from` to the end. */
    z.object({ type: z.literal('found'), offset: byteOffset.nullable() }),
    z.object({ type: z.literal('cancelled') }),
    z.object({ type: z.literal('failed'), reason: binarySearchFailureSchema }),
  ]),
});
export type BinarySearchEvent = z.infer<typeof binarySearchEventSchema>;
