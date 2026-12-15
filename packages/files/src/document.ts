import {
  FileLooksBinaryError,
  type BoafodeskApi,
  type DocumentState,
  type EventPayload,
  type InvokeResponse,
} from '@boafodesk/contracts';

/** How long typing must pause before unsaved text goes to main (hot exit backup). */
export const BUFFER_SYNC_DELAY_MS = 150;
/** Main refuses buffer:set above this many characters, so larger text is not backed up. */
export const BUFFER_MAX_CHARS = 64 * 1024 * 1024;

function isUtf8(encoding: string): boolean {
  return /^utf-?8$/i.test(encoding);
}

/** Same wording as main's EncodingLossError, which does not cross IPC. */
function unencodableMessage(encoding: string): string {
  return isUtf8(encoding)
    ? 'The text has characters that cannot be saved as UTF-8.'
    : `This file's encoding (${encoding}) can't hold some characters in the text. Use Save As to save it as UTF-8.`;
}

export type ExternalChange = EventPayload<'file:changed'>;

export type SaveResult =
  | { ok: true }
  | { ok: false; reason: 'cancelled' | 'changed-on-disk' | 'failed'; message?: string };

export interface DocumentCallbacks {
  /** The dirty flag changed. */
  onDirtyChange(dirty: boolean): void;
  /** The file changed or was deleted on disk while open. The editor shows a prompt. */
  onExternalChange(change: ExternalChange): void;
  /** The document's state changed (path after Save As, encoding, mtime). Write it to the session. */
  onStateChange(state: DocumentState): void;
}

export interface LoadedDocument {
  readonly text: string;
  readonly dirty: boolean;
}

function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

/**
 * The renderer side of a text document shown in a tab. Shared by the code
 * and Markdown editors.
 *
 * Unsaved text lives in main's buffer store, so it survives moving the tab,
 * a renderer crash and a restart (hot exit). Clean documents are not copied
 * to main: they are read from disk again when the tab is restored.
 *
 * The editor owns the live text. It calls `changed(getText)` on every edit;
 * the document pulls the text when it syncs, so large files are not copied
 * on every keystroke.
 */
export class TextDocument {
  private stateValue: DocumentState;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private getText: (() => string) | null = null;
  private watching: string | null = null;
  private offChanged: (() => void) | null = null;
  private disposed = false;
  /** Counts edits, so a save can tell whether the user typed while it ran. */
  private edits = 0;

  constructor(
    state: DocumentState,
    private readonly callbacks: DocumentCallbacks,
    private readonly api: BoafodeskApi = boafodesk(),
  ) {
    this.stateValue = { ...state };
  }

  get state(): DocumentState {
    return { ...this.stateValue };
  }

  get path(): string | null {
    return this.stateValue.path;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  /**
   * Loads the text: the unsaved buffer in main if there is one, otherwise the
   * file, otherwise empty. Starts watching the file.
   */
  async load(): Promise<LoadedDocument> {
    const buffer = await this.api.invoke('buffer:get', { bufferId: this.stateValue.bufferId });
    let text = '';
    if (buffer) {
      text = buffer.text;
      this.setDirty(buffer.dirty);
    } else if (this.stateValue.path !== null) {
      const file = textOf(
        await this.api.invoke('file:read', { path: this.stateValue.path }),
        this.stateValue.path,
      );
      text = file.text;
      this.updateState({
        encoding: file.encoding,
        bom: file.bom,
        eol: file.eol,
        diskMtimeMs: file.mtimeMs,
      });
      this.setDirty(false);
    }
    await this.watch();
    return { text, dirty: this.dirty };
  }

  /** Call after every edit. `getText` returns the editor's current text. */
  changed(getText: () => string): void {
    if (this.disposed) return;
    this.getText = getText;
    this.edits++;
    this.setDirty(true);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), BUFFER_SYNC_DELAY_MS);
  }

  /** Sends pending text to main now. Call before the tab is serialized for a move. */
  flush(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    const text = this.getText?.() ?? '';
    if (text.length > BUFFER_MAX_CHARS) {
      // An older, smaller backup would come back as the unsaved text on restore.
      this.api
        .invoke('buffer:delete', { bufferId: this.stateValue.bufferId })
        .catch((error: unknown) => console.error('Could not drop the old backup:', error));
      return;
    }
    this.api
      .invoke('buffer:set', { bufferId: this.stateValue.bufferId, text, dirty: this.dirty })
      .catch((error: unknown) => console.error('Could not back up unsaved text:', error));
  }

  /**
   * Writes the text to the file. Without a path, asks for one. With
   * `overwrite`, writes even if the file changed on disk since it was read.
   */
  async save(text: string, options: { overwrite?: boolean } = {}): Promise<SaveResult> {
    if (this.stateValue.path === null) return this.saveAs(text);
    return this.writeTo(
      this.stateValue.path,
      text,
      options.overwrite ? null : this.stateValue.diskMtimeMs,
    );
  }

  async saveAs(text: string, filter: 'any' | 'markdown' = 'any'): Promise<SaveResult> {
    const { path } = await this.api.invoke('dialog:saveAs', {
      ...(this.stateValue.path !== null ? { defaultPath: this.stateValue.path } : {}),
      filter,
    });
    if (path === null) return { ok: false, reason: 'cancelled' };
    // The file's encoding is kept when it can hold the text. Otherwise the new
    // file is written as UTF-8, which is what the save error tells the user to do.
    return this.writeTo(path, text, null, { fallbackToUtf8: true });
  }

  /** Reads the file again, dropping unsaved changes. Returns the new text. */
  async reload(): Promise<string> {
    if (this.stateValue.path === null) throw new Error('An untitled document has no file');
    this.cancelSync();
    const file = textOf(
      await this.api.invoke('file:read', { path: this.stateValue.path }),
      this.stateValue.path,
    );
    this.updateState({
      encoding: file.encoding,
      bom: file.bom,
      eol: file.eol,
      diskMtimeMs: file.mtimeMs,
    });
    await this.api.invoke('buffer:delete', { bufferId: this.stateValue.bufferId });
    this.setDirty(false);
    return file.text;
  }

  /** Keeps the editor's text after an outside change; the next save overwrites the file. */
  keepMine(mtimeMs: number | null): void {
    this.updateState({ diskMtimeMs: mtimeMs });
  }

  /** The user closed the tab: frees the buffer in main. */
  async close(): Promise<void> {
    this.cancelSync();
    await this.api.invoke('buffer:delete', { bufferId: this.stateValue.bufferId });
    this.dispose();
  }

  /** Unmount without ending anything main holds. Flushes pending text. */
  dispose(): void {
    if (this.disposed) return;
    this.flush();
    this.disposed = true;
    this.offChanged?.();
    this.offChanged = null;
    if (this.watching !== null) {
      this.api
        .invoke('file:unwatch', { path: this.watching })
        .catch((error: unknown) => console.error('Could not stop watching a file:', error));
      this.watching = null;
    }
  }

  private async writeTo(
    path: string,
    text: string,
    expectedMtimeMs: number | null,
    options: { fallbackToUtf8?: boolean } = {},
  ): Promise<SaveResult> {
    const editsAtStart = this.edits;
    try {
      const write = (encoding: string, bom: boolean) =>
        this.api.invoke('file:write', {
          path,
          text,
          encoding,
          bom,
          eol: this.stateValue.eol,
          expectedMtimeMs,
        });
      let result = await write(this.stateValue.encoding, this.stateValue.bom);
      if (
        !result.ok &&
        result.reason === 'unencodable' &&
        options.fallbackToUtf8 &&
        !isUtf8(this.stateValue.encoding)
      ) {
        result = await write('utf-8', false);
        if (result.ok) this.updateState({ encoding: 'utf-8', bom: false });
      }
      if (!result.ok) {
        if (result.reason === 'changed-on-disk') return { ok: false, reason: result.reason };
        return {
          ok: false,
          reason: 'failed',
          message: unencodableMessage(this.stateValue.encoding),
        };
      }
      this.updateState({ path, diskMtimeMs: result.mtimeMs });
      // Text typed while the write ran is not on disk: keep it dirty and backed up.
      if (this.edits === editsAtStart) {
        this.cancelSync();
        await this.api.invoke('buffer:delete', { bufferId: this.stateValue.bufferId });
        this.setDirty(false);
      }
      await this.watch();
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason: 'failed',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async watch(): Promise<void> {
    const path = this.stateValue.path;
    if (this.disposed || path === this.watching) return;
    if (this.watching !== null) {
      await this.api.invoke('file:unwatch', { path: this.watching });
      this.watching = null;
    }
    if (path === null) return;
    this.offChanged ??= this.api.on('file:changed', (change) => {
      if (change.path !== this.stateValue.path) return;
      // Our own save also changes the file. Its mtime is already recorded.
      if (change.change === 'changed' && change.mtimeMs === this.stateValue.diskMtimeMs) return;
      this.callbacks.onExternalChange(change);
    });
    await this.api.invoke('file:watch', { path });
    if (this.disposed) {
      // Disposed while the request ran: dispose() could not stop this watch.
      await this.api.invoke('file:unwatch', { path });
      return;
    }
    this.watching = path;
  }

  private cancelSync(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private setDirty(dirty: boolean): void {
    if (this.dirty === dirty) return;
    this.dirty = dirty;
    this.callbacks.onDirtyChange(dirty);
  }

  private updateState(patch: Partial<DocumentState>): void {
    this.stateValue = { ...this.stateValue, ...patch };
    this.callbacks.onStateChange(this.state);
  }
}

type FileRead = InvokeResponse<'file:read'>;

/** The text of a read, or FileLooksBinaryError when main refused the file as binary. */
function textOf(read: FileRead, path: string): Exclude<FileRead, { reason: 'binary' }> {
  if ('reason' in read) throw new FileLooksBinaryError(path);
  return read;
}
