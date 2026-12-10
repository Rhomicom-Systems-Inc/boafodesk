import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import type { RemoteEntry, RemoteFs } from '@boafodesk/contracts';
import { CONNECTION_CLOSED, type Connection } from './connection';
import type { FsCall } from './protocol';
import { isSafeName } from './safe-name';

/**
 * The type of a path as its folder listing reports it, so a symlink to a
 * folder is seen as a symlink. Falls back to stat when the parent cannot be
 * listed.
 */
async function lstatByListing(fs: RemoteFs, path: string): Promise<RemoteEntry | null> {
  const parent = posix.dirname(path);
  const name = posix.basename(path);
  if (parent !== path && name) {
    const entries = await fs.list(parent).catch(() => null);
    const found = entries?.find((entry) => entry.name === name);
    if (found) return found;
    if (entries) return null;
  }
  return fs.stat(path);
}

/** Deletes a folder and what it holds. Symlinks are deleted, never followed. */
async function removeTree(fs: RemoteFs, path: string, signal: AbortSignal): Promise<void> {
  for (const entry of await fs.list(path)) {
    if (signal.aborted) throw new Error(CONNECTION_CLOSED);
    if (!isSafeName(entry.name)) continue;
    const child = posix.join(path, entry.name);
    if (entry.type === 'directory') await removeTree(fs, child, signal);
    else await fs.removeFile(child);
  }
  await fs.removeDir(path);
}

async function fetchFile(
  fs: RemoteFs,
  remotePath: string,
  localPath: string,
  signal: AbortSignal,
): Promise<RemoteEntry> {
  const entry = await fs.stat(remotePath);
  if (!entry) throw new Error('The remote file does not exist');
  if (entry.type === 'directory') throw new Error('The remote path is a folder');
  // Written next to the target and renamed over it, so the target is never half written.
  const temp = join(
    dirname(localPath),
    `.${basename(localPath)}.${randomBytes(6).toString('hex')}.kdtmp`,
  );
  const handle = await open(temp, 'wx');
  let written = 0;
  try {
    try {
      for await (const chunk of fs.read(remotePath, 0, signal)) {
        await handle.write(chunk, 0, chunk.length, written);
        written += chunk.length;
      }
    } finally {
      await handle.close();
    }
    if (written !== entry.size) {
      throw new Error(`Received ${written} bytes, but the remote file has ${entry.size}`);
    }
    await rename(temp, localPath);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  return entry;
}

/** Runs one `call` request on the connection's browse session and returns its value. */
export function runCall(connection: Connection, call: FsCall): Promise<unknown> {
  const signal = connection.signal;
  switch (call.op) {
    case 'realpath':
      return connection.withBrowse((fs) => fs.realpath(call.path), true);
    case 'list':
      return connection.withBrowse(async (fs) => {
        const path = await fs.realpath(call.path);
        const entries = (await fs.list(path)).filter((entry) => isSafeName(entry.name));
        return { path, entries };
      }, true);
    case 'stat':
      return connection.withBrowse((fs) => fs.stat(call.path), true);
    case 'mkdir':
      return connection.withBrowse((fs) => fs.mkdir(call.path)).then(() => null);
    case 'rename':
      return connection
        .withBrowse(async (fs) => {
          // Many FTP servers replace the target on RNTO, so check first.
          if (call.to !== call.from) {
            const existing = await lstatByListing(fs, call.to).catch(() => null);
            if (existing) throw new Error('A file or folder with that name already exists.');
          }
          await fs.rename(call.from, call.to);
        })
        .then(() => null);
    case 'delete':
      return connection
        .withBrowse(async (fs) => {
          for (const path of call.paths) {
            const entry = await lstatByListing(fs, path);
            if (!entry) throw new Error(`${path} does not exist`);
            if (entry.type === 'directory') await removeTree(fs, path, signal);
            else await fs.removeFile(path);
          }
        })
        .then(() => null);
    case 'fetch':
      return connection.withBrowse((fs) => fetchFile(fs, call.remotePath, call.localPath, signal));
    case 'put':
      return connection.withBrowse(async (fs) => {
        await fs.write(
          call.remotePath,
          createReadStream(call.localPath, { highWaterMark: 256 * 1024 }),
          0,
          signal,
        );
        return fs.stat(call.remotePath);
      });
  }
}
