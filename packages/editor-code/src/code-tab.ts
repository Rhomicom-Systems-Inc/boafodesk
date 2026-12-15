import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
  completionKeymap,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  toggleTabFocusMode,
} from '@codemirror/commands';
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  Text,
  type Extension,
} from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { BINARY_KIND_ID, FileLooksBinaryError, documentStateSchema } from '@boafodesk/contracts';
import type {
  BoafodeskApi,
  TabContext,
  TabInstance,
  TextLocation,
  DocumentSymbol,
} from '@boafodesk/contracts';
import { TextDocument, type SaveResult } from '@boafodesk/files/renderer';
import { externalBarField, setExternalBar, type ExternalBarState } from './external-bar';
import { BACKUP_LIMIT_CHARS, LARGE_DOCUMENT_CHARS } from './large-file';
import { matchLanguage } from './languages';
import { formatJsonEdits } from './format-json';
import { openPreview, previewKindFor } from './preview';
import { hasTreeView, openTree } from './tree';
import { NAMESPACE } from './translations';
import {
  FONT_SIZE_KEY,
  TAB_SIZE_KEY,
  WORD_WRAP_KEY,
  readCodeSettings,
  settingSchemas,
  type CodeSettings,
} from './settings';
import { baseName, type CodeState } from './state';
import { extractSymbols } from './symbols';
import { editorTheme, highlightStyle } from './theme';
import './code.css';

/** Delay before the outline is asked to refresh after typing stops. */
export const SYMBOLS_DELAY_MS = 400;
/** Delay before cursor and scroll changes are written to the session. */
const STATE_DELAY_MS = 500;

/** Command ids the workbench may use for closing the active tab, checked at run time. */
const CLOSE_COMMAND_IDS: readonly string[] = ['workbench.closeTab', 'workspace.closeTab'];

/** Marks edits that replace the text with what is on disk, so they do not count as unsaved. */
const fromDisk = Annotation.define<boolean>();

const isMac = (): boolean => /Mac/i.test(globalThis.navigator?.platform ?? '');

const TAB_ESCAPE_MS = 2000;
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/** Lets keyboard users escape the editor via `Esc` then `Tab`, or `Ctrl+M` toggle. */
function tabEscapeExtension(): Extension {
  let locked = false;
  let escapeUntil = 0;

  const isEscaping = (): boolean => locked || Date.now() <= escapeUntil;
  const disarmEscape = (): void => {
    escapeUntil = 0;
  };
  const toggleLock = (view: EditorView): boolean => {
    locked = !locked;
    disarmEscape();
    view.setTabFocusMode(locked);
    return true;
  };

  return [
    EditorView.domEventHandlers({
      keydown: (event) => {
        if (
          escapeUntil > 0 &&
          event.key !== 'Escape' &&
          event.key !== 'Tab' &&
          !MODIFIER_KEYS.has(event.key)
        ) {
          disarmEscape();
        }
        return false;
      },
      blur: () => {
        disarmEscape();
        return false;
      },
    }),
    keymap.of([
      { key: 'Ctrl-m', run: toggleLock },
      { key: 'Shift-Alt-m', run: toggleLock },
      {
        key: 'Tab',
        run: (view) => (isEscaping() ? false : indentMore(view)),
        shift: (view) => (isEscaping() ? false : indentLess(view)),
      },
    ]),
    Prec.lowest(
      keymap.of([
        {
          key: 'Escape',
          run: (view) => {
            if (!locked) {
              escapeUntil = Date.now() + TAB_ESCAPE_MS;
              view.setTabFocusMode(TAB_ESCAPE_MS);
            }
            return false;
          },
        },
      ]),
    ),
  ];
}

let untitledCounter = 0;

function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type OptionalMethods =
  | 'close'
  | 'focus'
  | 'layout'
  | 'isDirty'
  | 'save'
  | 'saveAs'
  | 'getText'
  | 'getPath'
  | 'getSymbols'
  | 'reveal';

/** The tab instance with every optional method present. */
export type CodeTabInstance = TabInstance<CodeState> &
  Required<Pick<TabInstance<CodeState>, OptionalMethods>> & {
    /** The CodeMirror view once the text has loaded. For tests. */
    readonly view: EditorView | null;
    /** Resolves when the text has loaded (or failed to). For tests. */
    readonly ready: Promise<void>;
    readonly largeMode: boolean;
    /** Formats a JSON document with the editor's indent size. White space only. */
    formatDocument(): void;
  };

/**
 * Mounts a code editor tab. The text is loaded by TextDocument (unsaved
 * buffer first, then the file). The view is created after loading so a big
 * file is split into lines once, not twice.
 */
export function mountCode(
  host: HTMLElement,
  state: CodeState,
  context: TabContext,
): CodeTabInstance {
  const { services } = context;
  // The strings are registered under editor-code, not under the kind id.
  const t = (key: string, values?: Record<string, string | number>): string =>
    context.t(`${NAMESPACE}:${key}`, values);
  const api = boafodesk();
  const root = document.createElement('div');
  root.style.height = '100%';
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  root.style.minHeight = '0';
  host.append(root);
  // The editor, the loading note or the error go here, below the toolbar.
  const content = document.createElement('div');
  content.style.flex = '1';
  content.style.minHeight = '0';
  content.style.display = 'flex';
  content.style.flexDirection = 'column';
  root.append(content);

  const untitledName = state.path === null ? `Untitled-${++untitledCounter}` : null;
  const languageCompartment = new Compartment();
  const fontCompartment = new Compartment();
  const tabCompartment = new Compartment();
  const wrapCompartment = new Compartment();

  let view: EditorView | null = null;
  let disposed = false;
  let largeMode = false;
  let selection = state.selection;
  let scrollTop = state.scrollTop;
  let pendingLocation = state.location;
  let pendingBar: ExternalBarState | null = null;
  let languagePath: string | null | undefined;
  let languageToken = 0;
  let backupWarned = false;
  let symbolsTimer: ReturnType<typeof setTimeout> | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  const unsubscribers: (() => void)[] = [];

  const textDoc = new TextDocument(
    documentStateSchema.parse(state),
    {
      onDirtyChange: (dirty) => context.setDirty(dirty),
      onExternalChange: (change) =>
        showExternalChange(change.change, change.mtimeMs, change.ownWrite === true),
      onStateChange: () => {
        updateTitle();
        updatePreviewBar();
        void applyLanguage();
        context.stateChanged();
      },
    },
    api,
  );

  const getText = (): string => view?.state.doc.toString() ?? '';

  function updateTitle(): void {
    const path = textDoc.path;
    context.setTitle(path !== null ? baseName(path) : (untitledName ?? t('title')));
  }

  const previewBar = document.createElement('div');
  previewBar.className = 'kd-code-toolbar';
  previewBar.setAttribute('role', 'toolbar');
  previewBar.setAttribute('aria-label', t('toolbarLabel'));
  previewBar.hidden = true;
  const previewButton = document.createElement('button');
  previewButton.type = 'button';
  previewButton.textContent = t('preview');
  previewButton.title = t('previewHint');
  previewButton.addEventListener('click', () => {
    const path = textDoc.path;
    if (path !== null) void openPreview(services, path);
  });
  const treeButton = document.createElement('button');
  treeButton.type = 'button';
  treeButton.textContent = t('tree');
  treeButton.title = t('treeHint');
  treeButton.addEventListener('click', () => {
    const path = textDoc.path;
    if (path !== null) void openTree(services, path, view?.state.doc.length ?? 0);
  });
  previewBar.append(previewButton, treeButton);
  root.prepend(previewBar);

  /**
   * Preview shows for HTML and SVG files, Tree for XML and JSON files. A new
   * file has no name yet, so it has neither.
   */
  function updatePreviewBar(): void {
    const path = textDoc.path;
    previewButton.hidden = path === null || previewKindFor(path) === null;
    treeButton.hidden = path === null || !hasTreeView(path);
    previewBar.hidden = previewButton.hidden && treeButton.hidden;
  }

  /** Lays out the JSON text with the editor's indent size. Only white space changes. */
  function formatDocument(): void {
    if (!view) return;
    const text = view.state.doc.toString();
    const changes = formatJsonEdits(text, view.state.tabSize).map((edit) => ({
      from: edit.offset,
      to: edit.offset + edit.length,
      insert: edit.content,
    }));
    if (changes.length > 0) view.dispatch({ changes });
  }

  function scheduleSymbols(): void {
    if (largeMode) return;
    if (symbolsTimer !== null) clearTimeout(symbolsTimer);
    symbolsTimer = setTimeout(() => {
      symbolsTimer = null;
      context.symbolsChanged();
    }, SYMBOLS_DELAY_MS);
  }

  function scheduleStateChanged(): void {
    if (stateTimer !== null) clearTimeout(stateTimer);
    stateTimer = setTimeout(() => {
      stateTimer = null;
      context.stateChanged();
    }, STATE_DELAY_MS);
  }

  function warnIfBackupUnavailable(length: number): void {
    if (length <= BACKUP_LIMIT_CHARS) {
      backupWarned = false;
      return;
    }
    if (backupWarned) return;
    backupWarned = true;
    services.showStatus(t('backupUnavailable'));
  }

  async function applyLanguage(): Promise<void> {
    const path = textDoc.path;
    if (largeMode || !view || path === languagePath) return;
    languagePath = path;
    const token = ++languageToken;
    const description = matchLanguage(path);
    let extension: Extension = [];
    if (description) {
      try {
        extension = await description.load();
      } catch (error) {
        services.showStatus(t('languageFailed', { name: description.name }));
        console.error('Could not load a language:', error);
      }
    }
    if (disposed || !view || token !== languageToken) return;
    view.dispatch({ effects: languageCompartment.reconfigure(extension) });
    scheduleSymbols();
  }

  function fontExtension(size: number): Extension {
    return EditorView.theme({ '.cm-scroller': { fontSize: `${size}px` } });
  }

  function tabExtension(size: number): Extension {
    return [EditorState.tabSize.of(size), indentUnit.of(' '.repeat(size))];
  }

  function wrapExtension(wrap: boolean): Extension {
    return wrap && !largeMode ? EditorView.lineWrapping : [];
  }

  function buildExtensions(settings: CodeSettings): Extension[] {
    const searchKeys = searchKeymap.filter(
      // Go to line is a workbench command on Ctrl+G, and Mod-Alt-g opens a
      // panel the workbench replaces.
      (binding) => binding.key !== 'Mod-Alt-g' && (isMac() || binding.key !== 'Mod-g'),
    );
    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      closeBrackets(),
      search({ top: true }),
      languageCompartment.of([]),
      fontCompartment.of(fontExtension(settings.fontSize)),
      tabCompartment.of(tabExtension(settings.tabSize)),
      wrapCompartment.of(wrapExtension(settings.wordWrap)),
      editorTheme,
      externalBarField,
      EditorView.contentAttributes.of({ 'aria-label': t('editorLabel') }),
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap.filter((binding) => binding.run !== toggleTabFocusMode),
        ...searchKeys,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
      ]),
      tabEscapeExtension(),
      EditorView.updateListener.of((update) => {
        const edited = update.docChanged;
        const fromFile = update.transactions.some((tr) => tr.annotation(fromDisk) === true);
        if (edited && !fromFile) {
          textDoc.changed(getText);
          warnIfBackupUnavailable(update.state.doc.length);
        }
        if (edited) scheduleSymbols();
        if (edited || update.selectionSet) {
          const main = update.state.selection.main;
          selection = { anchor: main.anchor, head: main.head };
          scheduleStateChanged();
        }
      }),
    ];
    if (!largeMode) {
      extensions.push(
        syntaxHighlighting(highlightStyle),
        codeFolding(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        autocompletion({ override: [completeAnyWord] }),
      );
    }
    return extensions;
  }

  function clampOffset(value: number, length: number): number {
    return Math.max(0, Math.min(value, length));
  }

  function positionOf(doc: Text, location: TextLocation): number {
    const line = doc.line(Math.max(1, Math.min(location.line, doc.lines)));
    return line.from + Math.max(0, Math.min((location.column ?? 1) - 1, line.length));
  }

  function mountView(text: string): void {
    largeMode = text.length > LARGE_DOCUMENT_CHARS;
    const length = text.length;
    const initialSelection = selection
      ? EditorSelection.single(
          clampOffset(selection.anchor, length),
          clampOffset(selection.head, length),
        )
      : undefined;
    const editorState = EditorState.create({
      doc: text,
      ...(initialSelection ? { selection: initialSelection } : {}),
      extensions: buildExtensions(readCodeSettings(services)),
    });
    content.textContent = '';
    view = new EditorView({ state: editorState, parent: content });
    const main = view.state.selection.main;
    selection = { anchor: main.anchor, head: main.head };
    view.dom.style.flex = '1';
    view.dom.style.minHeight = '0';
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    if (scrollTop !== undefined) view.scrollDOM.scrollTop = scrollTop;
    if (textDoc.isDirty()) warnIfBackupUnavailable(length);
    if (pendingBar) {
      view.dispatch({ effects: setExternalBar.of(pendingBar) });
      pendingBar = null;
    }
    if (pendingLocation) {
      const location = pendingLocation;
      pendingLocation = undefined;
      reveal(location);
    }
    void applyLanguage();
    subscribeToSettings();
  }

  function onScroll(): void {
    if (!view) return;
    scrollTop = view.scrollDOM.scrollTop;
    scheduleStateChanged();
  }

  function subscribeToSettings(): void {
    const watch = (key: string, apply: (value: unknown) => void): void => {
      try {
        unsubscribers.push(services.settings.onChange(key, apply));
      } catch (error) {
        console.error(`Could not watch setting ${key}:`, error);
      }
    };
    watch(FONT_SIZE_KEY, (value) => {
      const parsed = settingSchemas.fontSize.safeParse(value);
      if (parsed.success)
        view?.dispatch({ effects: fontCompartment.reconfigure(fontExtension(parsed.data)) });
    });
    watch(TAB_SIZE_KEY, (value) => {
      const parsed = settingSchemas.tabSize.safeParse(value);
      if (parsed.success)
        view?.dispatch({ effects: tabCompartment.reconfigure(tabExtension(parsed.data)) });
    });
    watch(WORD_WRAP_KEY, (value) => {
      const parsed = settingSchemas.wordWrap.safeParse(value);
      if (parsed.success)
        view?.dispatch({ effects: wrapCompartment.reconfigure(wrapExtension(parsed.data)) });
    });
  }

  function showError(message: string): void {
    content.textContent = '';
    const error = document.createElement('div');
    error.setAttribute('role', 'alert');
    error.style.height = '100%';
    error.style.boxSizing = 'border-box';
    error.style.overflow = 'auto';
    error.style.overflowWrap = 'anywhere';
    error.style.padding = '12px';
    error.style.color = 'var(--kd-danger)';
    error.textContent = message;
    content.append(error);
  }

  /**
   * Main refused the file as binary (a restored tab or Open with). The tab
   * offers the binary view and never saves, since it has no text.
   */
  function showBinaryOffer(path: string): void {
    content.textContent = '';
    const box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.padding = '12px';
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.alignItems = 'flex-start';
    box.style.gap = '8px';
    const message = document.createElement('p');
    message.style.margin = '0';
    message.textContent = t('looksBinary');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'kd-btn';
    open.textContent = t('openInBinaryView');
    open.addEventListener('click', () => {
      services.openFile(path, { kindId: BINARY_KIND_ID }).catch((error: unknown) => {
        services.showStatus(t('loadFailed', { message: errorMessage(error) }));
      });
    });
    box.append(message, open);
    content.append(box);
  }

  function setBar(bar: ExternalBarState | null): void {
    if (view) view.dispatch({ effects: setExternalBar.of(bar) });
    else pendingBar = bar;
  }

  function closeCommandId(): string | null {
    try {
      const found = services
        .listCommands()
        .find((command) => CLOSE_COMMAND_IDS.includes(command.id));
      return found?.id ?? null;
    } catch {
      return null;
    }
  }

  function showExternalChange(
    kind: 'changed' | 'deleted',
    mtimeMs: number | null,
    ownWrite: boolean,
  ): void {
    if (kind === 'changed' && ownWrite && !textDoc.isDirty()) {
      // The app wrote this version (Replace all) and nothing unsaved is lost, so take it.
      void reloadFromDisk();
      return;
    }
    // A deleted file only comes back if the user saves, so the text counts as unsaved.
    if (kind === 'deleted') textDoc.changed(getText);
    const keep = (): void => {
      textDoc.keepMine(kind === 'deleted' ? null : mtimeMs);
      setBar(null);
      view?.focus();
    };
    const actions: { label: string; run(): void }[] =
      kind === 'changed'
        ? [
            { label: t('reload'), run: () => void reloadFromDisk() },
            { label: t('keepMine'), run: keep },
          ]
        : [{ label: t('keep'), run: keep }];
    const closeId = kind === 'deleted' ? closeCommandId() : null;
    if (closeId !== null) {
      actions.push({
        label: t('closeTab'),
        run: () => {
          services.runCommand(closeId).catch((error: unknown) => {
            services.showStatus(t('closeFailed', { message: errorMessage(error) }));
          });
        },
      });
    }
    setBar({
      kind,
      message: kind === 'changed' ? t('changedOnDisk') : t('deletedFromDisk'),
      actions,
    });
  }

  async function reloadFromDisk(): Promise<void> {
    let text: string;
    try {
      text = await textDoc.reload();
    } catch (error) {
      services.showStatus(t('reloadFailed', { message: errorMessage(error) }));
      return;
    }
    const current = view;
    if (disposed || !current) return;
    const old = current.state.doc.lineAt(current.state.selection.main.head);
    const column = current.state.selection.main.head - old.from;
    const next = Text.of(text.split('\n'));
    const line = next.line(Math.min(old.number, next.lines));
    const head = line.from + Math.min(column, line.length);
    current.dispatch({
      changes: { from: 0, to: current.state.doc.length, insert: next },
      selection: EditorSelection.cursor(head),
      effects: [setExternalBar.of(null), EditorView.scrollIntoView(head, { y: 'nearest' })],
      annotations: fromDisk.of(true),
    });
  }

  function reveal(location: TextLocation): void {
    if (!view) {
      pendingLocation = location;
      return;
    }
    const pos = positionOf(view.state.doc, location);
    view.dispatch({
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  }

  async function handleSave(run: (text: string) => Promise<SaveResult>): Promise<boolean> {
    const text = getText();
    let result = await run(text);
    if (!result.ok && result.reason === 'changed-on-disk') {
      const answer = await api.invoke('dialog:message', {
        type: 'warning',
        message: t('conflictMessage'),
        detail: t('conflictDetail'),
        buttons: [t('overwrite'), t('cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (answer.response !== 0) return false;
      result = await textDoc.save(text, { overwrite: true });
    }
    if (result.ok) {
      setBar(null);
      return true;
    }
    if (result.reason === 'failed') {
      services.showStatus(t('saveFailed', { message: result.message ?? '' }));
    }
    return false;
  }

  const ready = textDoc
    .load()
    .then(({ text }) => {
      if (disposed) return;
      mountView(text);
    })
    .catch((error: unknown) => {
      if (disposed) return;
      if (error instanceof FileLooksBinaryError) showBinaryOffer(error.path);
      else showError(t('loadFailed', { message: errorMessage(error) }));
    });

  const loading = document.createElement('div');
  loading.className = 'kd-code-loading';
  loading.setAttribute('role', 'status');
  loading.textContent = t('loading');
  content.append(loading);
  updateTitle();
  updatePreviewBar();

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    if (symbolsTimer !== null) clearTimeout(symbolsTimer);
    if (stateTimer !== null) clearTimeout(stateTimer);
    for (const off of unsubscribers) off();
    textDoc.dispose();
    view?.destroy();
    view = null;
    root.remove();
  }

  return {
    get view() {
      return view;
    },
    get largeMode() {
      return largeMode;
    },
    ready,
    serialize: () => {
      textDoc.flush();
      const next: CodeState = { ...textDoc.state };
      if (selection) next.selection = selection;
      if (view) next.scrollTop = view.scrollDOM.scrollTop;
      else if (scrollTop !== undefined) next.scrollTop = scrollTop;
      if (pendingLocation) next.location = pendingLocation;
      return next;
    },
    dispose,
    close: async () => {
      if (stateTimer !== null) clearTimeout(stateTimer);
      await textDoc.close();
      dispose();
    },
    focus: () => view?.focus(),
    layout: () => view?.requestMeasure(),
    isDirty: () => textDoc.isDirty(),
    // The edit menu, with spelling suggestions where a word is misspelled.
    contextMenu: () => 'edit',
    save: () => (view ? handleSave((text) => textDoc.save(text)) : Promise.resolve(false)),
    saveAs: () => (view ? handleSave((text) => textDoc.saveAs(text)) : Promise.resolve(false)),
    getText,
    getPath: () => textDoc.path,
    getSymbols: (): readonly DocumentSymbol[] =>
      view && !largeMode ? extractSymbols(view.state) : [],
    reveal,
    formatDocument,
  };
}
