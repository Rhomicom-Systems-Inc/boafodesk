import type {
  EventPayload,
  BoafodeskApi,
  SidebarViewInstance,
  TextSearchQuery,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { createIcon } from '@boafodesk/ui/icons';
import { splitGlobList } from './glob';
import './search.css';

export const FIND_IN_FILES_VIEW_ID = 'search.findInFiles';

/** Wait after the last keystroke before a search starts. */
export const SEARCH_DEBOUNCE_MS = 300;

/** Longest replacement text shown in the confirm dialog, which caps its message at 2000 characters. */
const MAX_SHOWN_REPLACEMENT = 200;

type SearchEvent =
  | { readonly type: 'result'; readonly payload: EventPayload<'search:result'> }
  | { readonly type: 'done'; readonly payload: EventPayload<'search:done'> };

interface Run {
  /** Null until main answered search:start. Events that arrive earlier wait in `buffered`. */
  id: string | null;
  buffered: SearchEvent[];
}

interface FileGroup {
  readonly path: string;
  /** Modified time of the file when it was searched. */
  readonly mtimeMs: number;
  readonly row: HTMLElement;
  chevron: SVGSVGElement;
  readonly matchRows: HTMLElement[];
  count: number;
  expanded: boolean;
}

type Attributes = Record<string, string>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function fileApi(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The find in files panel of the sidebar. */
export class FindInFilesView implements SidebarViewInstance {
  private readonly root: HTMLElement;
  private readonly queryInput: HTMLInputElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly includeInput: HTMLInputElement;
  private readonly excludeInput: HTMLInputElement;
  private readonly regexButton: HTMLButtonElement;
  private readonly caseButton: HTMLButtonElement;
  private readonly wordButton: HTMLButtonElement;
  private readonly replaceButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly problems: HTMLElement;
  private readonly tree: HTMLElement;
  private readonly noFolder: HTMLElement;
  private readonly unsubscribers: (() => void)[] = [];
  private readonly groups = new Map<string, FileGroup>();
  private timer: number | null = null;
  private run: Run | null = null;
  private running = false;
  private matchCount = 0;
  private resultQuery: TextSearchQuery | null = null;
  private notice = '';
  private searchProblems: string[] = [];
  private replaceProblems: string[] = [];
  private focusedRow: HTMLElement | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly services: WorkbenchServices,
    private readonly api: BoafodeskApi = fileApi(),
  ) {
    const t = (key: string) => this.t(key);
    this.queryInput = el('input', {
      type: 'text',
      class: 'kd-search-input',
      'aria-label': t('queryLabel'),
      placeholder: t('queryPlaceholder'),
      spellcheck: 'false',
    });
    this.regexButton = this.toggle('.*', t('useRegex'));
    this.caseButton = this.toggle('Aa', t('matchCase'));
    this.wordButton = this.toggle('ab', t('wholeWord'));
    this.replaceInput = el('input', {
      type: 'text',
      class: 'kd-search-input',
      'aria-label': t('replaceLabel'),
      placeholder: t('replacePlaceholder'),
      spellcheck: 'false',
    });
    this.replaceButton = el(
      'button',
      { type: 'button', class: 'kd-search-button' },
      t('replaceAll'),
    );
    this.replaceButton.disabled = true;
    this.includeInput = el('input', {
      type: 'text',
      class: 'kd-search-input',
      'aria-label': t('includeLabel'),
      placeholder: t('includePlaceholder'),
      spellcheck: 'false',
    });
    this.excludeInput = el('input', {
      type: 'text',
      class: 'kd-search-input',
      'aria-label': t('excludeLabel'),
      placeholder: t('excludePlaceholder'),
      spellcheck: 'false',
    });
    this.status = el('div', {
      class: 'kd-search-status',
      role: 'status',
      'aria-live': 'polite',
    });
    this.problems = el('ul', {
      class: 'kd-search-problems',
      'aria-label': t('problemsLabel'),
    });
    this.problems.hidden = true;
    this.tree = el('div', {
      class: 'kd-search-results',
      role: 'tree',
      'aria-label': t('resultsLabel'),
    });
    const addFolder = el('button', { type: 'button', class: 'kd-search-button' }, t('addFolder'));
    this.noFolder = el(
      'div',
      { class: 'kd-search-nofolder' },
      el('span', {}, t('noFolderMessage')),
      addFolder,
    );
    this.root = el(
      'div',
      { class: 'kd-search', role: 'region', 'aria-label': t('findInFiles') },
      el(
        'div',
        { class: 'kd-search-row' },
        this.queryInput,
        this.regexButton,
        this.caseButton,
        this.wordButton,
      ),
      el('div', { class: 'kd-search-row' }, this.replaceInput, this.replaceButton),
      el('div', { class: 'kd-search-label' }, this.includeInput),
      el('div', { class: 'kd-search-label' }, this.excludeInput),
      this.noFolder,
      this.status,
      this.problems,
      this.tree,
    );
    host.replaceChildren(this.root);

    const schedule = () => this.schedule();
    for (const input of [this.queryInput, this.includeInput, this.excludeInput]) {
      input.addEventListener('input', schedule);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') this.startNow();
      });
    }
    for (const button of [this.regexButton, this.caseButton, this.wordButton]) {
      button.addEventListener('click', () => {
        button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
        this.schedule();
      });
    }
    this.replaceInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !this.replaceButton.disabled) void this.replaceAll();
    });
    this.replaceButton.addEventListener('click', () => void this.replaceAll());
    addFolder.addEventListener('click', () => {
      this.services.projects.add().catch((error: unknown) => this.showError(error));
    });
    this.tree.addEventListener('keydown', (event) => this.onTreeKey(event));
    this.tree.addEventListener('click', (event) => this.onTreeClick(event));

    this.unsubscribers.push(
      this.api.on('search:result', (payload) => this.onEvent({ type: 'result', payload })),
      this.api.on('search:done', (payload) => this.onEvent({ type: 'done', payload })),
      this.services.projects.onChange(() => {
        this.updateNoFolder();
        if (this.queryInput.value !== '') this.startNow();
      }),
    );
    this.updateNoFolder();
  }

  focus(): void {
    this.queryInput.focus();
    this.queryInput.select();
  }

  dispose(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.cancelRun();
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.host.replaceChildren();
  }

  private t(key: string, values?: Record<string, string | number>): string {
    return this.services.translate(`search:${key}`, values);
  }

  private toggle(text: string, label: string): HTMLButtonElement {
    return el(
      'button',
      {
        type: 'button',
        class: 'kd-search-button',
        'aria-pressed': 'false',
        'aria-label': label,
        title: label,
      },
      text,
    );
  }

  private pressed(button: HTMLButtonElement): boolean {
    return button.getAttribute('aria-pressed') === 'true';
  }

  private updateNoFolder(): void {
    const empty = this.services.projects.list().length === 0;
    this.noFolder.hidden = !empty;
    if (empty) this.setStatus('');
  }

  private schedule(): void {
    this.replaceProblems = [];
    this.renderProblems();
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.updateReplaceButton();
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.startNow();
    }, SEARCH_DEBOUNCE_MS);
  }

  private buildQuery(): TextSearchQuery | null {
    const pattern = this.queryInput.value;
    const roots = this.services.projects.list();
    if (pattern === '' || roots.length === 0) return null;
    return {
      pattern,
      isRegex: this.pressed(this.regexButton),
      caseSensitive: this.pressed(this.caseButton),
      wholeWord: this.pressed(this.wordButton),
      include: splitGlobList(this.includeInput.value),
      exclude: splitGlobList(this.excludeInput.value),
      roots: [...roots],
    };
  }

  private cancelRun(): void {
    const run = this.run;
    this.run = null;
    this.running = false;
    if (run?.id) {
      this.api.invoke('search:cancel', { searchId: run.id }).catch(() => {
        // The search may already have finished, which is fine.
      });
    }
  }

  private startNow(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.cancelRun();
    this.clearResults();
    this.searchProblems = [];
    this.renderProblems();
    const query = this.buildQuery();
    if (!query) {
      this.setStatus('');
      return;
    }
    const run: Run = { id: null, buffered: [] };
    this.run = run;
    this.resultQuery = query;
    this.running = true;
    this.setStatus(this.t('searching'));
    this.api.invoke('search:start', query).then(
      ({ searchId }) => {
        if (this.run !== run) {
          this.api.invoke('search:cancel', { searchId }).catch(() => {
            // The search may already have finished, which is fine.
          });
          return;
        }
        run.id = searchId;
        const pending = run.buffered;
        run.buffered = [];
        for (const event of pending) this.onEvent(event);
      },
      (error: unknown) => {
        if (this.run !== run) return;
        this.run = null;
        this.running = false;
        this.showError(error);
      },
    );
    this.updateReplaceButton();
  }

  private onEvent(event: SearchEvent): void {
    const run = this.run;
    if (!run) return;
    if (run.id === null) {
      run.buffered.push(event);
      return;
    }
    if (event.payload.searchId !== run.id) return;
    if (event.type === 'result') {
      this.addResult(event.payload.path, event.payload.mtimeMs, event.payload.matches);
      this.setStatus(this.t('searching'));
      return;
    }
    this.running = false;
    this.run = null;
    const { error, truncated, skipped, skippedCount } = event.payload;
    this.searchProblems = this.describeSkipped(skipped, skippedCount);
    this.renderProblems();
    if (error !== undefined) {
      this.setStatus(this.t('searchFailed', { message: error }), true);
    } else {
      this.setStatus(this.summary(truncated));
    }
    this.notice = '';
    this.updateReplaceButton();
  }

  private summary(truncated: boolean): string {
    if (this.matchCount === 0) return this.joinNotice(this.t('noResults'));
    const files = this.groups.size;
    const text = this.t('summary', {
      results: this.t(this.matchCount === 1 ? 'resultOne' : 'resultMany', {
        count: this.matchCount,
      }),
      files: this.t(files === 1 ? 'fileOne' : 'fileMany', { count: files }),
    });
    return this.joinNotice(truncated ? `${text} ${this.t('truncated')}` : text);
  }

  private joinNotice(text: string): string {
    return this.notice === '' ? text : `${this.notice} ${text}`;
  }

  private setStatus(text: string, isError = false): void {
    this.status.textContent = text;
    this.status.dataset.error = String(isError);
  }

  private showError(error: unknown): void {
    this.setStatus(this.t('searchFailed', { message: errorMessage(error) }), true);
    this.updateReplaceButton();
  }

  private updateReplaceButton(): void {
    this.replaceButton.disabled = this.running || this.timer !== null || this.matchCount === 0;
  }

  private clearResults(): void {
    this.groups.clear();
    this.tree.replaceChildren();
    this.matchCount = 0;
    this.focusedRow = null;
    this.updateReplaceButton();
  }

  /** Splits a path into the file name and the folder shown dimmed after it. */
  private describePath(path: string): { name: string; dir: string } {
    const roots = this.services.projects.list();
    const root = roots.find(
      (candidate) => path.startsWith(candidate) && /[\\/]/.test(path.charAt(candidate.length)),
    );
    const shown = root ? path.slice(root.length + 1) : path;
    const cut = Math.max(shown.lastIndexOf('/'), shown.lastIndexOf('\\'));
    const dir = cut === -1 ? '' : shown.slice(0, cut);
    const name = shown.slice(cut + 1);
    if (!root || roots.length < 2) return { name, dir };
    const rootName = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
    return { name, dir: dir === '' ? rootName : `${rootName}/${dir}` };
  }

  private addResult(
    path: string,
    mtimeMs: number,
    matches: EventPayload<'search:result'>['matches'],
  ): void {
    const { name, dir } = this.describePath(path);
    const chevron = createIcon(
      'chevronDown',
      { size: 12, className: 'kd-search-chevron' },
      document,
    );
    const countBadge = el('span', { class: 'kd-search-count' }, String(matches.length));
    const row = el(
      'div',
      {
        class: 'kd-search-row-item',
        role: 'treeitem',
        'aria-level': '1',
        'aria-expanded': 'true',
        'aria-selected': 'false',
        'aria-label': this.t('fileLabel', {
          path: dir === '' ? name : `${dir}/${name}`,
          count: matches.length,
        }),
        tabindex: '-1',
        'data-path': path,
      },
      chevron,
      el('span', { class: 'kd-search-file' }, name),
      el('span', { class: 'kd-search-dir' }, dir),
      countBadge,
    );
    const group: FileGroup = {
      path,
      mtimeMs,
      row,
      chevron,
      matchRows: [],
      count: matches.length,
      expanded: true,
    };
    this.groups.set(path, group);
    this.updateGroupPositions();
    this.tree.append(row);
    for (const [index, match] of matches.entries()) {
      const lead = match.preview.length - match.preview.trimStart().length;
      const cut = Math.min(lead, match.previewOffset);
      const text = match.preview.slice(cut);
      const start = match.previewOffset - cut;
      const end = Math.min(text.length, start + match.length);
      const preview = el(
        'span',
        { class: 'kd-search-preview' },
        text.slice(0, start),
        el('mark', {}, text.slice(start, end)),
        text.slice(end),
      );
      const matchRow = el(
        'div',
        {
          class: 'kd-search-row-item',
          role: 'treeitem',
          'aria-level': '2',
          'aria-selected': 'false',
          'aria-setsize': String(matches.length),
          'aria-posinset': String(index + 1),
          'aria-label': this.t('matchLabel', { line: match.line, text: text.trim() }),
          tabindex: '-1',
          'data-level': '2',
          'data-path': path,
          'data-line': String(match.line),
          'data-column': String(match.column),
        },
        el('span', { class: 'kd-search-line' }, String(match.line)),
        preview,
      );
      group.matchRows.push(matchRow);
      this.tree.append(matchRow);
    }
    this.matchCount += matches.length;
    if (!this.focusedRow) this.setFocusable(row);
    this.updateReplaceButton();
  }

  private updateGroupPositions(): void {
    const size = String(this.groups.size);
    let pos = 1;
    for (const group of this.groups.values()) {
      group.row.setAttribute('aria-setsize', size);
      group.row.setAttribute('aria-posinset', String(pos++));
    }
  }

  private setFocusable(row: HTMLElement): void {
    if (this.focusedRow) {
      this.focusedRow.tabIndex = -1;
      this.focusedRow.setAttribute('aria-selected', 'false');
    }
    this.focusedRow = row;
    row.tabIndex = 0;
    row.setAttribute('aria-selected', 'true');
  }

  private visibleRows(): HTMLElement[] {
    return Array.from(this.tree.querySelectorAll<HTMLElement>('.kd-search-row-item')).filter(
      (row) => !row.hidden,
    );
  }

  private moveFocus(row: HTMLElement | undefined): void {
    if (!row) return;
    this.setFocusable(row);
    row.focus();
  }

  private toggleGroup(group: FileGroup, expanded: boolean): void {
    group.expanded = expanded;
    group.row.setAttribute('aria-expanded', String(expanded));
    const nextChevron = createIcon(
      expanded ? 'chevronDown' : 'chevronRight',
      { size: 12, className: 'kd-search-chevron' },
      document,
    );
    group.chevron.replaceWith(nextChevron);
    group.chevron = nextChevron;
    for (const row of group.matchRows) row.hidden = !expanded;
  }

  private groupOf(row: HTMLElement): FileGroup | undefined {
    return this.groups.get(row.dataset.path ?? '');
  }

  private openMatch(row: HTMLElement): void {
    const path = row.dataset.path;
    const line = Number(row.dataset.line);
    const column = Number(row.dataset.column);
    if (!path || !Number.isInteger(line)) return;
    this.services
      .openFile(path, { location: { line, column } })
      .catch((error: unknown) => this.showError(error));
  }

  private onTreeClick(event: MouseEvent): void {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.kd-search-row-item');
    if (!row) return;
    this.setFocusable(row);
    const group = this.groupOf(row);
    if (row.dataset.level === '2') this.openMatch(row);
    else if (group) this.toggleGroup(group, !group.expanded);
  }

  private onTreeKey(event: KeyboardEvent): void {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.kd-search-row-item');
    if (!row) return;
    const rows = this.visibleRows();
    const index = rows.indexOf(row);
    const group = this.groupOf(row);
    const isMatch = row.dataset.level === '2';
    let handled = true;
    switch (event.key) {
      case 'ArrowDown':
        this.moveFocus(rows[index + 1]);
        break;
      case 'ArrowUp':
        this.moveFocus(rows[index - 1]);
        break;
      case 'Home':
        this.moveFocus(rows[0]);
        break;
      case 'End':
        this.moveFocus(rows[rows.length - 1]);
        break;
      case 'ArrowRight':
        if (!isMatch && group) {
          if (!group.expanded) this.toggleGroup(group, true);
          else this.moveFocus(group.matchRows[0]);
        }
        break;
      case 'ArrowLeft':
        if (isMatch && group) this.moveFocus(group.row);
        else if (group?.expanded) this.toggleGroup(group, false);
        break;
      case 'Enter':
      case ' ':
        if (isMatch) this.openMatch(row);
        else if (group) this.toggleGroup(group, !group.expanded);
        break;
      default:
        handled = false;
    }
    if (handled) event.preventDefault();
  }

  private describeSkipped(
    skipped: readonly { path: string; reason: string }[],
    total = skipped.length,
  ): string[] {
    const lines = skipped.map(({ path, reason }) =>
      this.t('problemLine', { path: this.describeFull(path), reason: this.t(`skip_${reason}`) }),
    );
    if (total > skipped.length) {
      lines.push(this.t('moreSkipped', { count: total - skipped.length }));
    }
    return lines;
  }

  private describeFull(path: string): string {
    const { name, dir } = this.describePath(path);
    return dir === '' ? name : `${dir}/${name}`;
  }

  private renderProblems(): void {
    const lines = [...this.replaceProblems, ...this.searchProblems];
    this.problems.replaceChildren(...lines.map((line) => el('li', {}, line)));
    this.problems.hidden = lines.length === 0;
  }

  /** Paths of files that a tab of this window shows with unsaved changes. */
  private dirtyPaths(): Set<string> {
    const dirty = new Set<string>();
    for (const tab of this.services.listTabs()) {
      const instance = tab.instance;
      const path = instance?.getPath?.();
      if (path && instance?.isDirty?.()) dirty.add(path);
    }
    return dirty;
  }

  private async replaceAll(): Promise<void> {
    const query = this.resultQuery;
    if (!query || this.running || this.matchCount === 0) return;
    const dirty = this.dirtyPaths();
    const unsaved = [...this.groups.values()].filter((group) => dirty.has(group.path));
    const targets = [...this.groups.values()].filter((group) => !dirty.has(group.path));
    const matchCount = targets.reduce((sum, group) => sum + group.count, 0);
    this.replaceProblems = this.describeSkipped(
      unsaved.map((group) => ({ path: group.path, reason: 'unsaved' })),
    );
    this.renderProblems();
    if (targets.length === 0) return;
    const replacement = this.replaceInput.value;
    try {
      const { response } = await this.api.invoke('dialog:message', {
        type: 'question',
        message: this.t('replaceConfirm', {
          results: this.t(matchCount === 1 ? 'resultOne' : 'resultMany', { count: matchCount }),
          files: this.t(targets.length === 1 ? 'fileOne' : 'fileMany', { count: targets.length }),
          replacement:
            replacement.length > MAX_SHOWN_REPLACEMENT
              ? `${replacement.slice(0, MAX_SHOWN_REPLACEMENT)}...`
              : replacement,
        }),
        detail: this.t('replaceConfirmDetail'),
        buttons: [this.t('replaceAll'), this.t('cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;
      const { filesChanged, replacements, failed, skipped } = await this.api.invoke(
        'search:replace',
        {
          query,
          replacement,
          files: targets.map((group) => ({ path: group.path, mtimeMs: group.mtimeMs })),
        },
      );
      this.replaceProblems = [
        ...this.replaceProblems,
        ...this.describeSkipped(skipped),
        ...failed.map(({ path, message }) =>
          this.t('problemLine', { path: this.describeFull(path), reason: message }),
        ),
      ];
      this.notice = this.t('replaced', {
        results: this.t(replacements === 1 ? 'resultOne' : 'resultMany', { count: replacements }),
        files: this.t(filesChanged === 1 ? 'fileOne' : 'fileMany', { count: filesChanged }),
      });
      this.startNow();
      this.renderProblems();
    } catch (error) {
      this.showError(error);
    }
  }
}
