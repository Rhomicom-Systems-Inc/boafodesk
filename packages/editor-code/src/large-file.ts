/**
 * Documents longer than this many characters open in a light mode: no syntax
 * highlighting, autocompletion, selection-match highlighting, bracket
 * matching, folding or line wrapping. Files above 5 MB already open here
 * even when they are Markdown (LARGE_FILE_BYTES); 10 MB leaves ordinary
 * source files fully featured and switches off the features that scan or
 * parse beyond the visible lines before they can stall typing.
 */
export const LARGE_DOCUMENT_CHARS = 10 * 1024 * 1024;

/** buffer:set accepts at most this many characters, so larger dirty text has no hot-exit backup. */
export const BACKUP_LIMIT_CHARS = 64 * 1024 * 1024;
