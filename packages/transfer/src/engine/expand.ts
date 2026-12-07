import { lstat, mkdir, readdir, stat } from 'node:fs/promises';
import { basename, join, posix } from 'node:path';
import type { RemoteEntry } from '@kentedesk/contracts';
import type { Connection } from './connection';
import { isSafeName } from './safe-name';

/** One file found while expanding a queue:add request. */
export interface FoundFile {
  localPath: string;
  remotePath: string;
  /** Size if known from the walk. */
  size: number | null;
  /** Set when the file cannot be transferred. The job fails with this message on every attempt. */
  error?: string;
}

export type FileSink = (file: FoundFile) => void;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Creates a remote folder unless it exists already. */
export async function ensureRemoteDir(connection: Connection, path: string): Promise<void> {
  await connection.withBrowse(async (fs) => {
    const existing = await fs.stat(path);
    if (existing?.type === 'directory') return;
    await fs.mkdir(path);
  }, true);
}

/**
 * Walks local sources for an upload. Folders are walked with lstat:
 * symlinks to folders are skipped (they could loop), symlinks to files are
 * followed. Remote folders are created on the way.
 */
export async function expandUpload(
  connection: Connection,
  sources: readonly string[],
  targetDir: string,
  sink: FileSink,
  signal: AbortSignal,
): Promise<void> {
  const visit = async (local: string, remote: string, top: boolean): Promise<void> => {
    if (signal.aborted) return;
    let info;
    try {
      info = await lstat(local);
      if (info.isSymbolicLink()) {
        const target = await stat(local);
        if (!target.isFile()) return;
        info = target;
      }
    } catch (error) {
      if (top) sink({ localPath: local, remotePath: remote, size: null, error: messageOf(error) });
      return;
    }
    if (info.isFile()) {
      sink({ localPath: local, remotePath: remote, size: info.size });
      return;
    }
    if (!info.isDirectory()) return;
    try {
      await ensureRemoteDir(connection, remote);
      const names = (await readdir(local)).sort();
      for (const name of names) await visit(join(local, name), posix.join(remote, name), false);
    } catch (error) {
      if (signal.aborted) return;
      sink({ localPath: local, remotePath: remote, size: null, error: messageOf(error) });
    }
  };
  for (const source of sources) {
    await visit(source, posix.join(targetDir, basename(source)), true);
  }
}

/**
 * Walks remote sources for a download. Every name from the server must be a
 * plain path segment, else that entry becomes a failed job. Symlinked
 * folders are not followed. Local folders are created on the way.
 */
export async function expandDownload(
  connection: Connection,
  sources: readonly string[],
  targetDir: string,
  sink: FileSink,
  signal: AbortSignal,
): Promise<void> {
  const visit = async (remote: string, local: string, entry: RemoteEntry | null): Promise<void> => {
    if (signal.aborted) return;
    let info = entry;
    try {
      if (!info || info.type === 'symlink') {
        info = await connection.withBrowse((fs) => fs.stat(remote), true);
      }
    } catch (error) {
      sink({ localPath: local, remotePath: remote, size: null, error: messageOf(error) });
      return;
    }
    if (!info) {
      if (!entry) {
        sink({
          localPath: local,
          remotePath: remote,
          size: null,
          error: 'The remote file does not exist',
        });
      }
      return;
    }
    if (info.type === 'file') {
      sink({ localPath: local, remotePath: remote, size: info.size });
      return;
    }
    // A symlink that still reads as a symlink, or a folder reached through one, is not followed.
    if (info.type !== 'directory' || entry?.type === 'symlink') return;
    try {
      await mkdir(local, { recursive: true });
      const entries = await connection.withBrowse((fs) => fs.list(remote), true);
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const child of entries) {
        if (!isSafeName(child.name)) {
          sink({
            localPath: local,
            remotePath: posix.join(remote, child.name),
            size: null,
            error: 'The server sent an unusable file name',
          });
          continue;
        }
        await visit(posix.join(remote, child.name), join(local, child.name), child);
      }
    } catch (error) {
      if (signal.aborted) return;
      sink({ localPath: local, remotePath: remote, size: null, error: messageOf(error) });
    }
  };
  for (const source of sources) {
    const name = posix.basename(source);
    if (!isSafeName(name)) {
      sink({
        localPath: targetDir,
        remotePath: source,
        size: null,
        error: 'The server sent an unusable file name',
      });
      continue;
    }
    await visit(source, join(targetDir, name), null);
  }
}
