import {
  TREE_KIND_ID,
  type BoafodeskApi,
  type ContextMenuItem,
  type ContextMenuRequest,
  type ContextMenuResult,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import { baseName, button as mediaButton, errorText, el, type Translate } from '../media/dom';
import { boafodesk, watchFile } from '../media/file-watch';
import { createWorkerJob, type TreeParseJobFactory } from './tree-client';
import type { TreeIssue, TreeModel } from './tree-model';
import { copyValue, pathOf, resolvePath, COPY_LIMIT } from './tree-paths';
import { loadTree, type TreeLoad } from './tree-source';
import {
  createTreeState,
  MAX_SAVED_EXPANDED,
  restoreTreeState,
  treeStateSchema,
  type TreeState,
} from './tree-state';
import { TreeView } from './tree-view';
import './tree.css';

/** Issues listed under the tree. A file with thousands of errors lists the first of them. */
const MAX_LISTED_ISSUES = 200;
const FIND_DELAY_MS = 150;
const STATE_DELAY_MS = 400;

export interface TreeTabDeps {
  readonly api?: () => BoafodeskApi;
  readonly createJob?: TreeParseJobFactory;
}

export type TreeTabInstance = TabInstance<TreeState> & {
  /** Resolves when the first load has finished, whatever its result. For tests. */
  readonly ready: Promise<void>;
  /** Resolves when the load running now, or queued, has finished. For tests. */
  settled(): Promise<void>;
  readonly view: TreeView | null;
};

export function createTreeTabKind(deps: TreeTabDeps = {}): TabKind<TreeState> {
  return {
    id: TREE_KIND_ID,
    titleKey: 'viewers:tree.title',
    stateSchema: treeStateSchema,
    create: createTreeState,
    restore: restoreTreeState,
    render: (host, state, context) => mountTree(host, state, context, deps),
  };
}

function mountTree(
  host: HTMLElement,
  initial: TreeState,
  context: TabContext,
  deps: TreeTabDeps,
): TreeTabInstance {
  const { services } = context;
  const api = deps.api ?? boafodesk;
  const createJob = deps.createJob ?? createWorkerJob;
  const t: Translate = (key, values) => context.t(`viewers:${key}`, values);
  const path = initial.path;
  const name = baseName(path);

  const saved: TreeState = initial;
  let model: TreeModel | null = null;
  let view: TreeView | null = null;
  let running: Promise<void> | null = null;
  let reloadQueued = false;
  let disposed = false;
  let loadSeq = 0;
  let findTimer: ReturnType<typeof setTimeout> | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  const pathCache = new Map<number, string>();

  const button = (label: string, run: () => void): HTMLButtonElement =>
    mediaButton(label, run, 'kd-tree-button');

  // ---- Page ----

  const root = el('div', {
    class: 'kd-tree',
    role: 'region',
    'aria-label': t('tree.viewLabel', { name }),
  });
  const toolbar = el('div', {
    class: 'kd-tree-toolbar',
    role: 'toolbar',
    'aria-label': t('tree.toolbar'),
  });
  const findInput = el('input', {
    type: 'search',
    class: 'kd-tree-find',
    'aria-label': t('tree.findLabel'),
    placeholder: t('tree.find'),
  });
  const findCount = el('span', { class: 'kd-tree-count', role: 'status' });
  const nodeCount = el('span', { class: 'kd-tree-count' });
  const findPrevious = button(t('tree.findPrevious'), () => stepFind(-1));
  const findNext = button(t('tree.findNext'), () => stepFind(1));
  const expandAll = button(t('tree.expandAll'), () => view?.expandAll());
  const collapseAll = button(t('tree.collapseAll'), () => view?.collapseAll());
  const copyPathButton = button(t('tree.copyPath'), () => void copyPath());
  const copyValueButton = button(t('tree.copyValue'), () => void copyValueOfSelection());
  const goToSource = button(t('tree.goToSource'), () => openSource(view?.selectedNode ?? -1));
  toolbar.append(
    findInput,
    findPrevious,
    findNext,
    findCount,
    expandAll,
    collapseAll,
    copyPathButton,
    copyValueButton,
    goToSource,
    nodeCount,
  );
  const message = el('p', { class: 'kd-tree-message', role: 'status' }, t('tree.loading'));
  const body = el('div', { class: 'kd-tree-body' });
  const issuesPanel = el('div', {
    class: 'kd-tree-issues',
    role: 'region',
    'aria-label': t('tree.issuesLabel'),
  });
  issuesPanel.hidden = true;
  root.append(toolbar, message, body, issuesPanel);
  host.append(root);
  updateActions();
  context.setTitle(t('tree.tabTitle', { name }));

  // ---- Paths and state ----

  function nodePath(node: number): string {
    let known = pathCache.get(node);
    if (known === undefined) {
      known = pathOf(model!, node);
      pathCache.set(node, known);
    }
    return known;
  }

  function currentState(): TreeState {
    if (view === null || model === null) return saved;
    const paths = view
      .expandedNodes()
      .map(nodePath)
      .sort((a, b) => a.length - b.length)
      .slice(0, MAX_SAVED_EXPANDED);
    const selected = view.selectedNode;
    return {
      path,
      expanded: paths,
      selected: selected >= 0 ? nodePath(selected) : null,
      scrollTop: view.scrollTop,
    };
  }

  function stateChanged(): void {
    if (stateTimer !== null) clearTimeout(stateTimer);
    stateTimer = setTimeout(() => {
      stateTimer = null;
      if (!disposed) context.stateChanged();
    }, STATE_DELAY_MS);
  }

  // ---- Showing results ----

  function showMessage(text: string, alert: boolean): void {
    message.hidden = false;
    message.setAttribute('role', alert ? 'alert' : 'status');
    message.textContent = text;
  }

  function dropTree(): void {
    view?.dispose();
    view = null;
    model = null;
    pathCache.clear();
    findCount.textContent = '';
    nodeCount.textContent = '';
    updateActions();
  }

  function updateActions(): void {
    const hasTree = view !== null;
    const hasSelection = hasTree && view!.selectedNode >= 0;
    for (const control of [findInput, findPrevious, findNext, expandAll, collapseAll]) {
      (control as HTMLInputElement | HTMLButtonElement).disabled = !hasTree;
    }
    copyPathButton.disabled = !hasSelection;
    copyValueButton.disabled = !hasSelection;
    goToSource.disabled = !hasSelection || (model?.line[view!.selectedNode] ?? 0) === 0;
  }

  function listIssues(issues: readonly TreeIssue[]): void {
    issuesPanel.textContent = '';
    issuesPanel.hidden = issues.length === 0;
    if (issues.length === 0) return;
    const list = el('ul', { class: 'kd-tree-issue-list' });
    for (const issue of issues.slice(0, MAX_LISTED_ISSUES)) {
      const item = el('li', { class: `kd-tree-issue kd-tree-issue-${issue.severity}` });
      item.append(
        el(
          'strong',
          {},
          issue.severity === 'error' ? t('tree.issueError') : t('tree.issueWarning'),
        ),
      );
      if (issue.line > 0) {
        item.append(
          el(
            'span',
            { class: 'kd-tree-issue-place' },
            ` ${t('tree.issueLocation', { line: issue.line, column: issue.column })}: `,
          ),
        );
      } else item.append(': ');
      item.append(el('span', {}, issue.message));
      if (issue.line > 0) {
        const go = button(t('tree.goToSource'), () => openLocation(issue.line, issue.column));
        item.append(' ', go);
      }
      list.append(item);
    }
    issuesPanel.append(list);
    if (issues.length > MAX_LISTED_ISSUES) {
      issuesPanel.append(
        el('p', {}, t('tree.issuesMore', { count: issues.length - MAX_LISTED_ISSUES })),
      );
    }
  }

  function showTree(next: TreeModel): void {
    const previous = currentState();
    dropTree();
    model = next;
    message.hidden = true;
    view = new TreeView(
      next,
      t,
      {
        onSelect: () => {
          updateActions();
          stateChanged();
        },
        onActivate: (node) => openSource(node),
        onExpandChange: stateChanged,
      },
      t('tree.treeLabel', { name }),
    );
    body.append(view.element);
    nodeCount.textContent = t('tree.nodeCount', { count: next.count - 1 });
    if (previous.expanded.length === 0 && previous.selected === null) view.openFirstLevel();
    else {
      const opened: number[] = [];
      for (const treePath of previous.expanded) {
        const node = resolvePath(next, treePath);
        if (node > 0) opened.push(node);
      }
      const selected = previous.selected === null ? -1 : resolvePath(next, previous.selected);
      view.restore(opened, selected, previous.scrollTop);
    }
    if (findInput.value !== '') runFind(false);
    updateActions();
  }

  function apply(outcome: TreeLoad): void {
    if (outcome.status === 'missing') {
      dropTree();
      listIssues([]);
      showMessage(t('tree.missing', { name }), true);
    } else if (outcome.status === 'not-file') {
      dropTree();
      listIssues([]);
      showMessage(t('tree.notFile'), true);
    } else if (outcome.status === 'too-large') {
      dropTree();
      listIssues([]);
      showMessage(t('tree.tooLarge'), true);
    } else if (outcome.status === 'changed') {
      showMessage(t('tree.changedWhileReading'), true);
    } else if (outcome.result.tooLarge) {
      dropTree();
      listIssues(outcome.result.issues);
      showMessage(
        t('tree.tooManyNodes', { limit: outcome.result.maxNodes.toLocaleString('en-US') }),
        true,
      );
    } else if (outcome.result.model === null) {
      dropTree();
      listIssues(outcome.result.issues);
      showMessage(t('tree.noTree'), true);
    } else {
      listIssues(outcome.result.issues);
      showTree(outcome.result.model);
    }
  }

  // ---- Loading ----

  /** Reads and shows the file. A call while one runs queues one more read after it. */
  function load(): Promise<void> {
    if (running !== null) {
      reloadQueued = true;
      return running;
    }
    running = (async () => {
      do {
        reloadQueued = false;
        const mine = ++loadSeq;
        try {
          const outcome = await loadTree({
            api: api(),
            path,
            createJob,
            cancelled: () => disposed || mine !== loadSeq,
          });
          if (disposed) return;
          apply(outcome);
        } catch (error) {
          if (disposed) return;
          dropTree();
          showMessage(t('tree.loadFailed', { message: errorText(error) }), true);
        }
      } while (reloadQueued && !disposed);
    })().finally(() => {
      running = null;
    });
    return running;
  }

  const stopWatching = watchFile(api(), path, (change) => {
    if (change.change === 'deleted') {
      loadSeq += 1;
      dropTree();
      listIssues([]);
      showMessage(t('tree.missing', { name }), true);
      return;
    }
    void load();
  });
  const ready = load();

  // ---- Actions ----

  function openLocation(line: number, column: number): void {
    services
      .openFile(path, {
        kindId: 'code',
        location: column > 0 ? { line, column } : { line },
      })
      .catch((error: unknown) =>
        services.showStatus(t('tree.openSourceFailed', { message: errorText(error) })),
      );
  }

  function openSource(node: number): void {
    if (model === null || node <= 0) return;
    const line = model.line[node]!;
    if (line > 0) openLocation(line, model.column[node]!);
  }

  async function copyText(text: string, done: string): Promise<void> {
    try {
      await api().invoke('clipboard:writeText', { text });
      services.showStatus(done);
    } catch (error) {
      services.showStatus(t('tree.copyFailed', { message: errorText(error) }));
    }
  }

  async function copyPath(): Promise<void> {
    const node = view?.selectedNode ?? -1;
    if (node > 0) await copyText(nodePath(node), t('tree.copiedPath'));
  }

  async function copyValueOfSelection(): Promise<void> {
    const node = view?.selectedNode ?? -1;
    if (model === null || node <= 0) return;
    const copied = copyValue(model, node);
    await copyText(
      copied.text,
      copied.truncated
        ? t('tree.copiedValueTruncated', { count: COPY_LIMIT.toLocaleString('en-US') })
        : t('tree.copiedValue'),
    );
  }

  function showFindState(state: { total: number; current: number; capped: boolean }): void {
    if (findInput.value === '') findCount.textContent = '';
    else if (state.total === 0) findCount.textContent = t('tree.findNone');
    else {
      findCount.textContent = t(state.capped ? 'tree.findCountCapped' : 'tree.findCount', {
        current: state.current,
        total: state.total,
      });
    }
  }

  function runFind(jump: boolean): void {
    if (view === null) return;
    let state = view.find(findInput.value);
    if (jump && state.total > 0) state = view.findStep(1);
    showFindState(state);
  }

  function stepFind(direction: 1 | -1): void {
    if (view === null) return;
    showFindState(view.findStep(direction));
  }

  findInput.addEventListener('input', () => {
    if (findTimer !== null) clearTimeout(findTimer);
    findTimer = setTimeout(() => {
      findTimer = null;
      runFind(true);
    }, FIND_DELAY_MS);
  });
  findInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (findTimer !== null) {
        clearTimeout(findTimer);
        findTimer = null;
        runFind(true);
      } else stepFind(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      findInput.value = '';
      runFind(false);
      view?.element.focus();
    }
  });
  root.addEventListener('keydown', (event) => {
    const command = event.ctrlKey || event.metaKey;
    if (!command || event.altKey) return;
    if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      findInput.focus();
      findInput.select();
    } else if (event.key.toLowerCase() === 'c' && event.target === view?.element) {
      event.preventDefault();
      void copyValueOfSelection();
    }
  });

  root.addEventListener('copy', (event) => {
    if (view === null || model === null) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
      return;
    }
    if ((window.getSelection()?.toString() ?? '') !== '') return;
    const node = view.selectedNode;
    if (node <= 0) return;
    const copied = copyValue(model, node);
    event.preventDefault();
    event.clipboardData?.setData('text/plain', copied.text);
    void copyText(
      copied.text,
      copied.truncated
        ? t('tree.copiedValueTruncated', { count: COPY_LIMIT.toLocaleString('en-US') })
        : t('tree.copiedValue'),
    );
  });

  function contextMenu(request: ContextMenuRequest): ContextMenuResult {
    if (
      request.target instanceof HTMLInputElement ||
      request.target instanceof HTMLTextAreaElement
    ) {
      return 'edit';
    }
    if (
      request.target instanceof Element &&
      request.target.closest('.kd-tree-issues') !== null &&
      (window.getSelection()?.toString() ?? '') !== ''
    ) {
      return 'edit';
    }
    if (view === null) return null;
    if (request.source === 'mouse') view.selectRowFromTarget(request.target);
    const node = view.selectedNode;
    const hasSelection = node > 0;
    const hasLocation = hasSelection && (model?.line[node] ?? 0) > 0;
    const items: ContextMenuItem[] = [
      {
        id: 'tree.copyPath',
        label: t('tree.copyPath'),
        enabled: hasSelection,
        run: () => void copyPath(),
      },
      {
        id: 'tree.copyValue',
        label: t('tree.copyValue'),
        enabled: hasSelection,
        accelerator: 'CmdOrCtrl+C',
        run: () => void copyValueOfSelection(),
      },
      {
        id: 'tree.goToSource',
        label: t('tree.goToSource'),
        enabled: hasLocation,
        run: () => openSource(node),
      },
      { type: 'separator' },
      {
        id: 'tree.expandAll',
        label: t('tree.expandAll'),
        run: () => view?.expandAll(),
      },
      {
        id: 'tree.collapseAll',
        label: t('tree.collapseAll'),
        run: () => view?.collapseAll(),
      },
    ];
    return items;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    loadSeq += 1;
    if (findTimer !== null) clearTimeout(findTimer);
    if (stateTimer !== null) clearTimeout(stateTimer);
    stopWatching();
    view?.dispose();
    root.remove();
  }

  return {
    ready,
    settled: () => running ?? Promise.resolve(),
    get view() {
      return view;
    },
    serialize: () => currentState(),
    dispose,
    close: dispose,
    focus: () => (view ? view.element.focus() : root.focus()),
    layout: () => undefined,
    contextMenu,
    getPath: () => path,
  };
}
