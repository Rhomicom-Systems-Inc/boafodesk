import { execFile } from 'node:child_process';
import { open, readdir, stat } from 'node:fs/promises';
import { ImportFormatError } from './common';
import { PUTTY_REGISTRY_KEY } from './putty';

/** Reads a file, refusing one larger than `maxBytes` without reading it all. */
export async function readFileCapped(path: string, maxBytes: number): Promise<Uint8Array> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    if (size > maxBytes) {
      throw new ImportFormatError(`The file is larger than ${Math.round(maxBytes / 1024)} KB.`);
    }
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export async function pathKind(path: string): Promise<'file' | 'dir' | null> {
  try {
    const info = await stat(path);
    if (info.isDirectory()) return 'dir';
    return info.isFile() ? 'file' : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function listDirectory(path: string): Promise<string[]> {
  return readdir(path);
}

/** Runs reg.exe without a shell. Rejects when the key does not exist or reg.exe is missing. */
export function queryPuttyRegistry(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'reg.exe',
      ['query', PUTTY_REGISTRY_KEY, '/s'],
      { windowsHide: true, maxBuffer: 20 * 1024 * 1024, encoding: 'utf8', timeout: 15_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}
