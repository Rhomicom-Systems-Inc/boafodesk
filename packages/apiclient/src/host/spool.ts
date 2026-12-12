import { open, unlink, type FileHandle } from 'node:fs/promises';

/** A spool file api-host writes a response body to. */
export interface SpoolFile {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** Closes and deletes the file, for a response that failed half way. */
  remove(): Promise<void>;
}

export type OpenSpool = (path: string) => Promise<SpoolFile>;

/**
 * Creates the spool file main named: exclusive create (fails if anything,
 * a link included, is already there), mode 0600.
 */
export const openSpoolFile: OpenSpool = async (path) => {
  const handle: FileHandle = await open(path, 'wx', 0o600);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await handle.close();
  };
  return {
    write: async (chunk) => {
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
        offset += bytesWritten;
      }
    },
    close,
    remove: async () => {
      await close();
      await unlink(path);
    },
  };
};
