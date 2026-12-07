export interface BufferEntry {
  readonly text: string;
  readonly dirty: boolean;
}

/**
 * Unsaved editor buffers, held in main so they survive a tab moving between
 * windows or a renderer reload. In memory only for M0; hot exit later writes
 * them to disk.
 */
export class BufferStore {
  private readonly buffers = new Map<string, BufferEntry>();

  get(bufferId: string): BufferEntry | null {
    return this.buffers.get(bufferId) ?? null;
  }

  set(bufferId: string, text: string, dirty: boolean): void {
    this.buffers.set(bufferId, { text, dirty });
  }

  delete(bufferId: string): boolean {
    return this.buffers.delete(bufferId);
  }

  get size(): number {
    return this.buffers.size;
  }
}
