import {
  API_HISTORY_MAX,
  type ApiHistoryEntry,
  type ApiRequestTemplate,
} from '@boafodesk/contracts';
import { maskTemplate } from '../shared/token-scan';

/**
 * The last API_HISTORY_MAX requests sent, in memory only, newest first.
 * Entries keep the template, never resolved values, with token-like
 * literals masked.
 */
export class History {
  private entries: ApiHistoryEntry[] = [];

  add(entry: Omit<ApiHistoryEntry, 'template'> & { template: ApiRequestTemplate }): void {
    this.entries = [{ ...entry, template: maskTemplate(entry.template) }, ...this.entries].slice(
      0,
      API_HISTORY_MAX,
    );
  }

  list(): ApiHistoryEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries = [];
  }
}
