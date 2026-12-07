import type { QuickPickItem, QuickPickOptions } from '@kentedesk/contracts';

/** How long typing must pause before the item provider runs again. */
export const QUICK_PICK_DEBOUNCE_MS = 60;

export interface QuickPickState<T> {
  readonly query: string;
  readonly items: readonly QuickPickItem<T>[];
  /** Index of the highlighted item, or -1 when the list is empty. */
  readonly active: number;
  /** True while the provider has not answered for the current query. */
  readonly loading: boolean;
  /** Message of the provider's last error, or null. */
  readonly error: string | null;
}

/**
 * The logic of the quick pick, apart from the DOM: debounced item requests,
 * dropping answers for queries that are no longer current, and the
 * highlighted item.
 */
export class QuickPickModel<T> {
  private current: QuickPickState<T>;
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    private readonly options: QuickPickOptions<T>,
    private readonly onChange: (state: QuickPickState<T>) => void,
    private readonly debounceMs = QUICK_PICK_DEBOUNCE_MS,
  ) {
    this.current = {
      query: options.initialQuery ?? '',
      items: [],
      active: -1,
      loading: true,
      error: null,
    };
  }

  get state(): QuickPickState<T> {
    return this.current;
  }

  /** Asks for the items of the initial query right away. */
  start(): void {
    this.load(this.current.query);
  }

  setQuery(query: string): void {
    if (this.disposed) return;
    this.update({ query, loading: true });
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.load(query);
    }, this.debounceMs);
  }

  /** Moves the highlight, wrapping around the ends. */
  move(delta: number): void {
    const count = this.current.items.length;
    if (count === 0) return;
    const from = this.current.active < 0 ? (delta > 0 ? -1 : 0) : this.current.active;
    this.update({ active: (((from + delta) % count) + count) % count });
  }

  setActive(index: number): void {
    if (index < 0 || index >= this.current.items.length) return;
    this.update({ active: index });
  }

  /**
   * The item Enter should pick: the highlighted one, but nothing while the
   * items still belong to an older query, so Enter never picks a stale item.
   */
  acceptable(): QuickPickItem<T> | null {
    return this.current.loading ? null : this.selected();
  }

  /** The highlighted item, or null. Its value may itself be null, so callers get the item. */
  selected(): QuickPickItem<T> | null {
    return this.current.items[this.current.active] ?? null;
  }

  dispose(): void {
    this.disposed = true;
    this.request += 1;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private load(query: string): void {
    const request = ++this.request;
    const isStale = (): boolean => this.disposed || request !== this.request;
    // Wrapped so a provider that throws synchronously is handled like a rejection.
    Promise.resolve()
      .then(() => this.options.items(query))
      .then(
        (items) => {
          if (isStale()) return;
          this.update({ items, active: items.length > 0 ? 0 : -1, loading: false, error: null });
        },
        (error: unknown) => {
          if (isStale()) return;
          this.update({
            items: [],
            active: -1,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
  }

  private update(patch: Partial<QuickPickState<T>>): void {
    if (this.disposed) return;
    this.current = { ...this.current, ...patch };
    this.onChange(this.current);
  }
}
