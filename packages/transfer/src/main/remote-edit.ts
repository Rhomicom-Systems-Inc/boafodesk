import { watch } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  remoteEntrySchema,
  UserFacingError,
  type EventPayload,
  type RemoteEditState,
  type RemoteEntry,
} from '@boafodesk/contracts';
import type { FsCall } from '../engine/protocol';
import { remoteBaseName } from '../paths';

/** How long after the last change to the local copy the upload starts. */
export const EDIT_DEBOUNCE_MS = 400;
/** Fetching or uploading one file may take longer than a folder listing. */
export const EDIT_TIMEOUT_MS = 15 * 60_000;
/**
 * Cache folders left by a crash are kept this long, so a copy with changes
 * that never reached the server can still be saved elsewhere, then deleted.
 */
export const STALE_CACHE_MS = 7 * 24 * 60 * 60_000;

/** Watches a folder. `onChange` gets the changed file name, or null if the system did not say. */
export type WatchFolder = (folder: string, onChange: (name: string | null) => void) => () => void;

export const watchFolder: WatchFolder = (folder, onChange) => {
  const watcher = watch(folder, { persistent: false }, (_event, name) =>
    onChange(name === null ? null : String(name)),
  );
  watcher.on('error', () => onChange(null));
  return () => watcher.close();
};

const WINDOWS_FORBIDDEN = /[<>:"|?*]/;

/**
 * True if a remote file name can be used as a local file name as it is.
 * Names that could leave the cache folder or that the local system would
 * change are refused rather than rewritten.
 */
export function isSafeCacheName(name: string, platform: NodeJS.Platform): boolean {
  if (name === '' || name === '.' || name === '..' || name.length > 255) return false;
  // eslint-disable-next-line no-control-regex
  if (/[/\\\u0000-\u001f]/.test(name)) return false;
  if (platform === 'win32') {
    if (WINDOWS_FORBIDDEN.test(name) || /[ .]$/.test(name)) return false;
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) return false;
  }
  return true;
}

interface LocalSignature {
  readonly size: number;
  readonly mtimeMs: number;
}

interface Edit {
  readonly editId: string;
  readonly connectionId: string;
  readonly remotePath: string;
  readonly localPath: string;
  readonly folder: string;
  readonly name: string;
  readonly windowId: number;
  /** The remote file as last downloaded or uploaded. Null if it was deleted and the user kept that. */
  remote: RemoteEntry | null;
  /** The local copy as last downloaded or uploaded, to ignore events that changed nothing. */
  local: LocalSignature;
  busy: boolean;
  /** A change arrived while busy. */
  again: boolean;
  /** Waiting for transfer:edit:resolve. */
  conflict: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  unwatch: () => void;
}

export interface RemoteEditDeps {
  /** <userData>/remote-edit */
  readonly root: string;
  readonly platform: NodeJS.Platform;
  call(connectionId: string, call: FsCall, timeoutMs: number): Promise<unknown>;
  grant(path: string): void;
  status(windowId: number, payload: EventPayload<'transfer:edit:status'>): void;
  newId(): string;
  watch: WatchFolder;
  debounceMs?: number;
  timeoutMs?: number;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function localSignature(path: string): Promise<LocalSignature | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const sameRemote = (a: RemoteEntry | null, b: RemoteEntry | null): boolean =>
  a === null || b === null ? a === b : a.size === b.size && a.mtimeMs === b.mtimeMs;

/**
 * Remote file editing: a local copy in a private cache folder, uploaded again
 * after each save unless the remote file changed since we last saw it.
 */
export class RemoteEdits {
  private readonly edits = new Map<string, Edit>();

  constructor(private readonly deps: RemoteEditDeps) {}

  private timeout(): number {
    return this.deps.timeoutMs ?? EDIT_TIMEOUT_MS;
  }

  async open(
    connectionId: string,
    remotePath: string,
    windowId: number,
  ): Promise<{ editId: string; localPath: string }> {
    const name = remoteBaseName(remotePath);
    if (!isSafeCacheName(name, this.deps.platform)) {
      throw new UserFacingError(`"${name}" cannot be used as a file name on this computer`);
    }
    const editId = this.deps.newId();
    const folder = join(this.deps.root, editId);
    const localPath = join(folder, name);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    let remote: RemoteEntry;
    let local: LocalSignature | null;
    try {
      remote = remoteEntrySchema.parse(
        await this.deps.call(connectionId, { op: 'fetch', remotePath, localPath }, this.timeout()),
      );
      local = await localSignature(localPath);
      if (!local) throw new UserFacingError('The downloaded file is missing');
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
    this.deps.grant(localPath);
    const edit: Edit = {
      editId,
      connectionId,
      remotePath,
      localPath,
      folder,
      name,
      windowId,
      remote,
      local,
      busy: false,
      again: false,
      conflict: false,
      timer: null,
      unwatch: () => undefined,
    };
    this.edits.set(editId, edit);
    // The folder is watched, not the file, so saves that replace the file are seen too.
    edit.unwatch = this.deps.watch(folder, (changed) => {
      if (changed === null || changed === name) this.schedule(edit);
    });
    return { editId, localPath };
  }

  private alive(edit: Edit): boolean {
    return this.edits.get(edit.editId) === edit;
  }

  private schedule(edit: Edit): void {
    if (!this.alive(edit)) return;
    if (edit.timer !== null) clearTimeout(edit.timer);
    edit.timer = setTimeout(() => {
      edit.timer = null;
      void this.sync(edit);
    }, this.deps.debounceMs ?? EDIT_DEBOUNCE_MS);
  }

  private send(edit: Edit, state: RemoteEditState, message?: string): void {
    if (!this.alive(edit)) return;
    this.deps.status(edit.windowId, {
      editId: edit.editId,
      remotePath: edit.remotePath,
      state,
      ...(message !== undefined ? { message } : {}),
    });
  }

  /** Uploads the local copy after a change, unless the remote file changed meanwhile. */
  private async sync(edit: Edit): Promise<void> {
    if (!this.alive(edit) || edit.conflict) return;
    if (edit.busy) {
      edit.again = true;
      return;
    }
    edit.busy = true;
    try {
      const local = await localSignature(edit.localPath);
      // Missing: an editor is between writing a temporary file and renaming it.
      if (!local || (local.size === edit.local.size && local.mtimeMs === edit.local.mtimeMs)) {
        return;
      }
      const remote = remoteEntrySchema
        .nullable()
        .parse(
          await this.deps.call(
            edit.connectionId,
            { op: 'stat', path: edit.remotePath },
            this.timeout(),
          ),
        );
      if (!this.alive(edit)) return;
      if (!sameRemote(remote, edit.remote)) {
        edit.conflict = true;
        this.send(
          edit,
          'conflict',
          remote === null
            ? 'The file was deleted or moved on the server since it was opened'
            : 'The file changed on the server since it was opened',
        );
        return;
      }
      await this.upload(edit, local);
    } catch (error) {
      this.send(edit, 'error', describe(error));
    } finally {
      edit.busy = false;
      if (edit.again) {
        edit.again = false;
        this.schedule(edit);
      }
    }
  }

  private async upload(edit: Edit, local: LocalSignature): Promise<void> {
    this.send(edit, 'uploading');
    const value = await this.deps.call(
      edit.connectionId,
      { op: 'put', localPath: edit.localPath, remotePath: edit.remotePath },
      this.timeout(),
    );
    if (!this.alive(edit)) return;
    edit.remote = remoteEntrySchema.parse(value);
    edit.local = local;
    this.send(edit, 'uploaded');
  }

  /** Answers a conflict: overwrite uploads the local copy, skip keeps the remote file. */
  async resolve(editId: string, action: 'overwrite' | 'skip', windowId: number): Promise<void> {
    const edit = this.edits.get(editId);
    if (!edit) throw new UserFacingError('This file is no longer being edited');
    if (edit.windowId !== windowId)
      throw new UserFacingError('This file is edited from another window');
    if (!edit.conflict) return;
    edit.conflict = false;
    edit.busy = true;
    try {
      const local = await localSignature(edit.localPath);
      if (!local) throw new UserFacingError('The local copy is missing');
      if (action === 'overwrite') {
        await this.upload(edit, local);
      } else {
        const remote = remoteEntrySchema
          .nullable()
          .parse(
            await this.deps.call(
              edit.connectionId,
              { op: 'stat', path: edit.remotePath },
              this.timeout(),
            ),
          );
        edit.remote = remote;
        edit.local = local;
      }
    } catch (error) {
      this.send(edit, 'error', describe(error));
    } finally {
      edit.busy = false;
      if (edit.again) {
        edit.again = false;
        this.schedule(edit);
      }
    }
  }

  /** Stops editing every file of a connection and deletes their local copies. */
  async connectionClosed(connectionId: string): Promise<void> {
    const ended = [...this.edits.values()].filter((edit) => edit.connectionId === connectionId);
    await Promise.all(ended.map((edit) => this.stop(edit)));
  }

  /** Stops every edit, e.g. after the remote-host process crashed. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.edits.values()].map((edit) => this.stop(edit)));
  }

  private async stop(edit: Edit): Promise<void> {
    this.edits.delete(edit.editId);
    if (edit.timer !== null) clearTimeout(edit.timer);
    edit.unwatch();
    await rm(edit.folder, { recursive: true, force: true });
  }

  /**
   * Deletes cache folders older than STALE_CACHE_MS. Run at startup: no edit
   * survives a restart, so every folder there is left over from a crash.
   */
  async sweep(now: number): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.deps.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    for (const name of names) {
      const folder = join(this.deps.root, name);
      const info = await stat(folder);
      if (now - info.mtimeMs < STALE_CACHE_MS) continue;
      await rm(folder, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}
