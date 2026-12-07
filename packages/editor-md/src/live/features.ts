/** A saved image, ready to link from the document. */
export interface ImageLink {
  src: string;
  alt: string;
}

/** What the live editor's rendered parts need from the tab that hosts them. */
export interface LiveFeatures {
  /** The document's file, or null while it is untitled. */
  documentPath(): string | null;
  /** True if remote images may load for this document. */
  remoteImagesAllowed(): boolean;
  /** The user asked to load remote images for this document. */
  allowRemoteImages(): void;
  /** Runs `listener` when image settings change. Returns the unsubscribe function. */
  onImageSettingsChange(listener: () => void): () => void;
  /** Translates a key in the editor-md namespace. */
  t(key: string, values?: Record<string, string | number>): string;
  /**
   * Images pasted or dropped into the editor. Returns true if it handles
   * them; it then inserts them itself with `insert`, which places them
   * where they were dropped (moved along with any edits since) and
   * returns false if that editor is gone.
   */
  handleImageFiles?(
    files: readonly File[],
    how: 'paste' | 'drop',
    insert: (images: readonly ImageLink[]) => boolean,
  ): boolean;
}
