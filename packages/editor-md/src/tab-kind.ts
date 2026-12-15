import {
  BINARY_KIND_ID,
  FileLooksBinaryError,
  type DocumentState,
  type DocumentSymbol,
  type BoafodeskApi,
  LARGE_FILE_BYTES,
  type TabContext,
  type TabInstance,
  type TabKind,
  type TextLocation,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import { type ExternalChange, type SaveResult, TextDocument } from '@boafodesk/files/renderer';
import { createMarkdownEditor, type MarkdownEditor } from './editor';
import {
  altFromFileName,
  dirname,
  isInside,
  pastedImageName,
  relativePath,
  remoteImagesAllowed,
} from './image-path';
import type { ImageLink, LiveFeatures } from './live/features';
import { insertImages } from './live/paste';
import { focusEnd } from './live/exit-block';
import { liveCursorLine, revealLiveLine } from './live/position';
import { remoteImagesSetting } from './settings';
import { createSourceEditor, type SourceEditor } from './source/source-editor';
import {
  createMarkdownState,
  type EditorMode,
  type MarkdownTabInit,
  markdownTabStateSchema,
  type MarkdownTabState,
  restoreMarkdownState,
} from './state';
import { extractHeadings } from './symbols';
import { readSetting, useMarkdownTheme } from './theme';
import { countText, formatCounts, markdownToPlainText } from './word-count';
import 'katex/dist/katex.min.css';
import './styles/markdown.css';

export { markdownTabStateSchema, type MarkdownTabState } from './state';

export const WORD_COUNT_ITEM = 'editor-md.words';
const SYMBOLS_DELAY_MS = 300;
const COUNT_DELAY_MS = 150;
/** Command ids the workbench may use for closing the active tab, checked at run time. */
const CLOSE_COMMAND_IDS: readonly string[] = ['workbench.closeTab', 'workspace.closeTab'];

/** Live editors by buffer id, so tests and measurements can reach them. */
const liveEditors = new Map<string, MarkdownEditor>();
/** Live editors still being destroyed, by buffer id. */
const closing = new Map<string, Promise<void>>();

export function getLiveEditor(bufferId: string): MarkdownEditor | undefined {
  return liveEditors.get(bufferId);
}

/** True if `text` is too large for the live editor, which only handles files up to LARGE_FILE_BYTES. */
export function tooLargeForLive(text: string): boolean {
  if (text.length > LARGE_FILE_BYTES) return true;
  // A UTF-16 code unit takes at most 3 bytes in UTF-8, so shorter text needs no count.
  if (text.length * 3 <= LARGE_FILE_BYTES) return false;
  return new TextEncoder().encode(text).length > LARGE_FILE_BYTES;
}

/** Resolves once the live editor of `bufferId` that was last unmounted is fully destroyed. */
export function editorClosed(bufferId: string): Promise<void> {
  return closing.get(bufferId) ?? Promise.resolve();
}

/** What the commands reach in a Markdown tab. */
export interface MarkdownController {
  readonly mode: EditorMode;
  /**
   * False until the document is loaded and shown, and for good after a
   * failed load. Until then getText() is not the document's text, so
   * export and similar commands must not run.
   */
  readonly loaded: boolean;
  toggleSourceMode(): Promise<void>;
  toggleFocusMode(): void;
  toggleTypewriterMode(): void;
  /** The live editor, or null in source mode or while loading. */
  liveEditor(): MarkdownEditor | null;
  /** The source editor, or null in live mode or while loading. */
  sourceEditor(): SourceEditor | null;
  /** True if the live view shows a remote image that is not allowed to load. */
  hasBlockedRemoteImages(): boolean;
  /** Lets remote images load for this document. */
  allowRemoteImages(): void;
}

const controllers = new WeakMap<object, MarkdownController>();

export function controllerOf(
  instance: TabInstance | null | undefined,
): MarkdownController | undefined {
  return instance ? controllers.get(instance) : undefined;
}

/** Which tab last wrote the word count, per window, so another tab does not clear it. */
const statusOwners = new WeakMap<WorkbenchServices, string>();

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function documentStateOf(state: MarkdownTabState): DocumentState {
  const { bufferId, path, encoding, bom, eol, diskMtimeMs } = state;
  return { bufferId, path, encoding, bom, eol, diskMtimeMs };
}

function defaultApi(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

export interface MarkdownTabKindOptions {
  /** The preload API. Tests pass an in-memory one. */
  api?: () => BoafodeskApi;
}

export function createMarkdownTabKind(
  options: MarkdownTabKindOptions = {},
): TabKind<MarkdownTabState> {
  const getApi = options.api ?? defaultApi;
  return {
    id: 'markdown',
    titleKey: 'editor-md:untitled',
    stateSchema: markdownTabStateSchema,
    create: (init) => createMarkdownState(init as MarkdownTabInit | undefined),
    restore: restoreMarkdownState,
    render: (host, state, context) => renderMarkdownTab(host, state, context, getApi()),
  };
}

export const markdownTabKind = createMarkdownTabKind();

function renderMarkdownTab(
  host: HTMLElement,
  initial: MarkdownTabState,
  context: TabContext,
  api: BoafodeskApi,
): TabInstance<MarkdownTabState> {
  const { services } = context;
  // The strings are registered under editor-md, not under the kind id.
  const t = (key: string, values?: Record<string, string | number>): string =>
    context.t(`editor-md:${key}`, values);
  const ownerDocument = host.ownerDocument;
  const tabState: MarkdownTabState = { ...initial };
  const bufferId = tabState.bufferId;

  const root = ownerDocument.createElement('div');
  root.className = 'kd-markdown';
  const bar = ownerDocument.createElement('div');
  bar.className = 'kd-md-bar';
  bar.setAttribute('role', 'alert');
  bar.hidden = true;
  const scroller = ownerDocument.createElement('div');
  scroller.className = 'kd-md-scroller';
  const loading = ownerDocument.createElement('div');
  loading.className = 'kd-md-loading';
  loading.setAttribute('role', 'status');
  loading.textContent = t('loading');
  scroller.append(loading);
  root.append(bar, scroller);
  host.append(root);
  // A press beside the page column or below the last block puts the cursor at the end.
  scroller.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !live) return;
    const target = event.target as Element | null;
    if (!target) return;
    const dom = live.view.dom;
    if (target === dom) {
      // Only the empty space under the last block, which ProseMirror would map into it.
      const last = dom.lastElementChild;
      if (!last || event.clientY <= last.getBoundingClientRect().bottom) return;
    } else if (dom.contains(target)) {
      return;
    } else if (target !== scroller && !target.classList.contains('kd-md-surface')) {
      return;
    }
    event.preventDefault();
    focusEnd(live.view);
  });

  let disposed = false;
  let loaded = false;
  /** Counts mounts, so a late image insert can tell that the editor it came from is gone. */
  let surfaceGeneration = 0;
  let live: MarkdownEditor | null = null;
  let source: SourceEditor | null = null;
  let lastText = '';
  let pendingCursor: { line: number; column: number } | null = tabState.selection ?? null;
  let pendingScroll: number | null = tabState.scrollTop ?? null;
  /** focus() came before the editor mounted, so finishMount gives it focus. */
  let pendingFocus = false;
  let switching: Promise<void> | null = null;
  let sessionRemoteAllowed = false;
  const imageListeners = new Set<() => void>();
  const offs: Array<() => void> = [];

  const titleFor = (path: string | null) => (path ? baseName(path) : t('untitled'));
  context.setTitle(titleFor(tabState.path));

  const doc = new TextDocument(
    documentStateOf(tabState),
    {
      onDirtyChange: (dirty) => context.setDirty(dirty),
      onExternalChange: (change) => showExternalChange(change),
      onStateChange: (next) => {
        const pathChanged = next.path !== tabState.path;
        Object.assign(tabState, next);
        context.setTitle(titleFor(next.path));
        context.stateChanged();
        if (pathChanged) notifyImages();
      },
    },
    api,
  );

  const getText = (): string => {
    if (live) return live.getMarkdown();
    if (source) return source.getText();
    return lastText;
  };

  // ---- Status bar word count ----

  const isActive = () => services.activeTab()?.tabId === context.tabId;
  let countTimer: ReturnType<typeof setTimeout> | null = null;
  const updateCount = () => {
    countTimer = null;
    if (disposed || !isActive()) return;
    let total: string;
    let selected = '';
    if (live) {
      const { state } = live.view;
      total = state.doc.textBetween(0, state.doc.content.size, '\n', '\n');
      const { from, to } = state.selection;
      if (from !== to) selected = state.doc.textBetween(from, to, '\n', '\n');
    } else if (source) {
      total = markdownToPlainText(source.getText());
      selected = markdownToPlainText(source.getSelectedText());
    } else {
      total = markdownToPlainText(lastText);
    }
    statusOwners.set(services, context.tabId);
    services.setStatusItem(
      WORD_COUNT_ITEM,
      formatCounts(t, countText(total), selected ? countText(selected) : null),
    );
  };
  const scheduleCount = () => {
    if (countTimer === null) countTimer = setTimeout(updateCount, COUNT_DELAY_MS);
  };
  const clearCount = () => {
    if (statusOwners.get(services) !== context.tabId) return;
    statusOwners.delete(services);
    services.setStatusItem(WORD_COUNT_ITEM, null);
  };
  offs.push(
    services.onActiveTabChange((tab) => {
      if (tab?.tabId === context.tabId) updateCount();
      else clearCount();
    }),
  );

  // ---- Outline ----

  let symbolTimer: ReturnType<typeof setTimeout> | null = null;
  let symbolsText: string | null = null;
  let symbols: DocumentSymbol[] = [];
  const scheduleSymbols = () => {
    if (symbolTimer !== null) clearTimeout(symbolTimer);
    symbolTimer = setTimeout(() => {
      symbolTimer = null;
      if (!disposed) context.symbolsChanged();
    }, SYMBOLS_DELAY_MS);
  };

  // ---- Typewriter mode ----

  let typewriterFrame: number | null = null;
  const centerCursor = () => {
    if (!tabState.typewriterMode || typewriterFrame !== null) return;
    typewriterFrame = requestAnimationFrame(() => {
      typewriterFrame = null;
      if (disposed) return;
      if (live) {
        const { view } = live;
        const coords = view.coordsAtPos(view.state.selection.head);
        const box = scroller.getBoundingClientRect();
        scroller.scrollTop += coords.top - (box.top + box.height / 2);
      } else if (source) {
        source.reveal(source.getCursor().line, source.getCursor().column);
      }
    });
  };

  const onUserChange = () => {
    doc.changed(getText);
    scheduleSymbols();
    scheduleCount();
  };
  const onSelectionChange = () => {
    scheduleCount();
    centerCursor();
  };

  // ---- Images ----

  const notifyImages = () => {
    for (const listener of imageListeners) listener();
  };
  offs.push(services.settings.onChange(remoteImagesSetting.key, notifyImages));

  const allowRemoteImages = () => {
    sessionRemoteAllowed = true;
    notifyImages();
    const path = doc.path;
    // Untitled documents are allowed for this session only: there is no path to remember.
    if (path === null) return;
    const allowed = readSetting<string[]>(services, remoteImagesSetting.key, []);
    if (remoteImagesAllowed(allowed, path)) return;
    services.settings
      .set(remoteImagesSetting.key, [...allowed, path])
      .catch((error: unknown) =>
        services.showStatus(t('settingFailed', { message: messageOf(error) })),
      );
  };

  const saveImages = async (
    files: readonly File[],
    how: 'paste' | 'drop',
    documentPath: string,
  ): Promise<Array<{ src: string; alt: string }>> => {
    const folder = dirname(documentPath);
    const dropped = how === 'drop' ? await api.grantDroppedFiles(files) : [];
    const paths = dropped.length === files.length ? dropped : [];
    const images: Array<{ src: string; alt: string }> = [];
    for (const [index, file] of files.entries()) {
      const droppedPath = paths[index];
      const name =
        how === 'paste' || !file.name ? pastedImageName(file.type, new Date()) : file.name;
      if (droppedPath && isInside(droppedPath, folder)) {
        images.push({
          src: encodeURI(relativePath(folder, droppedPath)),
          alt: altFromFileName(name),
        });
        continue;
      }
      const data = new Uint8Array(await file.arrayBuffer());
      const { relativePath: saved } = await api.invoke('file:writeAsset', {
        documentPath,
        fileName: name,
        data,
      });
      images.push({ src: encodeURI(saved), alt: altFromFileName(name) });
    }
    return images;
  };

  const features: LiveFeatures = {
    documentPath: () => doc.path,
    remoteImagesAllowed: () =>
      sessionRemoteAllowed ||
      remoteImagesAllowed(readSetting<string[]>(services, remoteImagesSetting.key, []), doc.path),
    allowRemoteImages,
    onImageSettingsChange: (listener) => {
      imageListeners.add(listener);
      return () => imageListeners.delete(listener);
    },
    t,
    handleImageFiles: (files, how, insert) => {
      const documentPath = doc.path;
      if (documentPath === null) {
        services.showStatus(t('saveBeforeImages'));
        return true;
      }
      const generation = surfaceGeneration;
      saveImages(files, how, documentPath)
        .then(async (images) => {
          if (disposed || images.length === 0) return;
          // The editor that took the paste or drop inserts at its mapped position if it is still shown.
          if (generation === surfaceGeneration && insert(images)) return;
          if (switching) await switching;
          if (!disposed) insertAtSelection(images);
        })
        .catch((error: unknown) =>
          services.showStatus(t('imageSaveFailed', { message: messageOf(error) })),
        );
      return true;
    },
  };

  /** Inserts images at the selection of whichever editor is shown now. */
  const insertAtSelection = (images: readonly ImageLink[]) => {
    if (live) insertImages(live.view, null, images);
    else if (source) source.insertImages(images);
  };

  // ---- Surfaces ----

  const currentCursor = (): { line: number; column: number } | null => {
    if (live) {
      const text = live.getMarkdown();
      return liveCursorLine(live.view, text, live.blocks(text));
    }
    if (source) return source.getCursor();
    return pendingCursor;
  };

  const revealIn = (location: { line: number; column: number }) => {
    if (live) {
      const text = live.getMarkdown();
      revealLiveLine(live.view, text, live.blocks(text), location.line);
    } else if (source) {
      source.reveal(location.line, location.column);
    }
  };

  const showError = (error: unknown) => {
    if (error instanceof FileLooksBinaryError) {
      showBinaryOffer(error.path);
      return;
    }
    const message = ownerDocument.createElement('div');
    message.className = 'kd-md-error';
    message.setAttribute('role', 'alert');
    message.textContent = t('loadFailed', { message: messageOf(error) });
    scroller.replaceChildren(message);
  };

  /** Main refused the file as binary. The tab offers the binary view and never saves. */
  const showBinaryOffer = (path: string) => {
    const box = ownerDocument.createElement('div');
    box.className = 'kd-md-binary';
    box.setAttribute('role', 'alert');
    box.style.padding = '12px';
    const message = ownerDocument.createElement('p');
    message.textContent = t('looksBinary');
    const open = ownerDocument.createElement('button');
    open.type = 'button';
    open.className = 'kd-btn';
    open.textContent = t('openInBinaryView');
    open.addEventListener('click', () => {
      services.openFile(path, { kindId: BINARY_KIND_ID }).catch((error: unknown) => {
        services.showStatus(t('loadFailed', { message: messageOf(error) }));
      });
    });
    box.append(message, open);
    scroller.replaceChildren(box);
  };

  const finishMount = () => {
    if (pendingCursor) revealIn(pendingCursor);
    pendingCursor = null;
    if (pendingScroll !== null) {
      const target = live ? scroller : source?.scroller;
      if (target) target.scrollTop = pendingScroll;
      pendingScroll = null;
    }
    scheduleCount();
    if (pendingFocus) {
      pendingFocus = false;
      if (live) live.view.focus();
      else source?.focus();
    }
  };

  const mount = async (mode: EditorMode, text: string): Promise<void> => {
    lastText = text;
    surfaceGeneration++;
    root.classList.toggle('kd-md-source-mode', mode === 'source');
    if (mode === 'source') {
      loading.remove();
      scroller.style.overflow = 'hidden';
      source = createSourceEditor(scroller, text, {
        onChange: onUserChange,
        onSelectionChange,
        features,
        focusMode: tabState.focusMode,
      });
      finishMount();
      return;
    }
    scroller.style.overflow = '';
    const surface = ownerDocument.createElement('div');
    surface.className = 'kd-md-surface';
    scroller.append(surface);
    const created = await createMarkdownEditor(surface, text, {
      onChange: onUserChange,
      onSelectionChange,
      features,
    });
    loading.remove();
    if (disposed || tabState.mode !== 'live') {
      await created.destroy();
      surface.remove();
      return;
    }
    live = created;
    liveEditors.set(bufferId, created);
    created.view.dom.setAttribute('aria-label', t('editorLabel'));
    finishMount();
  };

  const unmount = async (): Promise<void> => {
    if (source) {
      source.destroy();
      source = null;
    }
    if (live) {
      const current = live;
      live = null;
      liveEditors.delete(bufferId);
      const done = current
        .destroy()
        .catch((error: unknown) => console.error('Markdown editor failed to close:', error));
      closing.set(bufferId, done);
      void done.finally(() => {
        if (closing.get(bufferId) === done) closing.delete(bufferId);
      });
      await done;
    }
    scroller.replaceChildren();
  };

  const setText = (text: string) => {
    lastText = text;
    if (live) live.setMarkdown(text);
    else if (source) source.setText(text);
    scheduleSymbols();
    scheduleCount();
  };

  const ready = doc
    .load()
    .then(async ({ text }) => {
      if (disposed) return;
      if (tabState.mode === 'live' && tooLargeForLive(text)) {
        // Large files open in source mode: the live editor is too slow at this size.
        tabState.mode = 'source';
        context.stateChanged();
        services.showStatus(t('largeFileSourceMode'));
      }
      await mount(tabState.mode, text);
      if (disposed) return;
      loaded = true;
      scheduleSymbols();
    })
    .catch((error: unknown) => {
      if (!disposed) showError(error);
    });

  // ---- Outside changes and saving ----

  const hideBar = () => {
    bar.hidden = true;
    bar.replaceChildren();
  };

  const barButton = (label: string, run: () => void | Promise<void>) => {
    const button = ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      Promise.resolve(run()).catch((error: unknown) =>
        services.showStatus(t('reloadFailed', { message: messageOf(error) })),
      );
    });
    return button;
  };

  const keepMine = (mtimeMs: number | null) => {
    doc.keepMine(mtimeMs);
    doc.changed(getText);
    hideBar();
  };

  const closeCommandId = (): string | null => {
    try {
      const found = services
        .listCommands()
        .find((command) => CLOSE_COMMAND_IDS.includes(command.id));
      return found?.id ?? null;
    } catch {
      return null;
    }
  };

  function showExternalChange(change: ExternalChange): void {
    if (disposed) return;
    if (change.change === 'changed' && change.ownWrite === true && !doc.isDirty()) {
      // The app wrote this version (Replace all) and nothing unsaved is lost, so take it.
      doc
        .reload()
        .then((next) => {
          if (!disposed) setText(next);
        })
        .catch((error: unknown) =>
          services.showStatus(t('reloadFailed', { message: messageOf(error) })),
        );
      return;
    }
    // The tab now holds the only copy of the text, so closing it must ask first.
    if (change.change === 'deleted') doc.changed(getText);
    // Show the empty alert first, then fill it, so screen readers announce the new content.
    bar.hidden = false;
    const text = ownerDocument.createElement('span');
    text.className = 'kd-md-bar-text';
    if (change.change === 'deleted') {
      text.textContent = t('deletedOnDisk');
      const buttons = [barButton(t('keep'), () => keepMine(null))];
      const closeId = closeCommandId();
      if (closeId !== null) {
        buttons.push(
          barButton(t('closeTab'), () => {
            services.runCommand(closeId).catch((error: unknown) => {
              services.showStatus(t('closeFailed', { message: messageOf(error) }));
            });
          }),
        );
      }
      bar.replaceChildren(text, ...buttons);
    } else {
      text.textContent = t('changedOnDisk');
      bar.replaceChildren(
        text,
        barButton(t('reload'), async () => {
          const next = await doc.reload();
          setText(next);
          hideBar();
        }),
        barButton(t('keepMine'), () => keepMine(change.mtimeMs)),
      );
    }
  }

  /** Saving before the document loaded, or after it failed to, would write an empty file. */
  const canSave = (): boolean => {
    if (loaded) return true;
    services.showStatus(t('notLoaded'));
    return false;
  };

  const finishSave = async (result: SaveResult, text: string): Promise<boolean> => {
    let outcome = result;
    if (!outcome.ok && outcome.reason === 'changed-on-disk') {
      const { response } = await api.invoke('dialog:message', {
        type: 'warning',
        message: t('saveConflict'),
        detail: t('saveConflictDetail'),
        buttons: [t('overwrite'), t('cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return false;
      outcome = await doc.save(text, { overwrite: true });
    }
    if (outcome.ok) {
      hideBar();
      return true;
    }
    if (outcome.reason === 'failed') {
      services.showStatus(t('saveFailed', { message: outcome.message ?? '' }));
    }
    return false;
  };

  // ---- Modes ----

  const toggleSourceMode = (): Promise<void> => {
    if (switching) return switching;
    const run = async () => {
      await ready;
      if (disposed) return;
      const text = getText();
      const next: EditorMode = tabState.mode === 'live' ? 'source' : 'live';
      if (next === 'live' && tooLargeForLive(text)) {
        services.showStatus(t('largeFileSourceMode'));
        return;
      }
      pendingCursor = currentCursor();
      // Keep the text readable (save, export) while neither editor is mounted.
      lastText = text;
      await unmount();
      if (disposed) return;
      tabState.mode = next;
      await mount(next, text);
      context.stateChanged();
      instance.focus?.();
    };
    switching = run()
      .catch((error: unknown) => showError(error))
      .finally(() => {
        switching = null;
      });
    return switching;
  };

  const applyModes = () => {
    root.classList.toggle('kd-focus', tabState.focusMode);
    root.classList.toggle('kd-typewriter', tabState.typewriterMode);
    source?.setFocusMode(tabState.focusMode);
  };
  applyModes();

  const releaseTheme = useMarkdownTheme(ownerDocument, services, api, (message) =>
    services.showStatus(t('themeFailed', { message })),
  );

  const controller: MarkdownController = {
    get mode() {
      return tabState.mode;
    },
    toggleSourceMode,
    toggleFocusMode: () => {
      tabState.focusMode = !tabState.focusMode;
      applyModes();
      context.stateChanged();
    },
    toggleTypewriterMode: () => {
      tabState.typewriterMode = !tabState.typewriterMode;
      applyModes();
      centerCursor();
      context.stateChanged();
    },
    get loaded() {
      return loaded;
    },
    liveEditor: () => live,
    sourceEditor: () => source,
    hasBlockedRemoteImages: () =>
      live !== null && scroller.querySelector('.kd-image-allow') !== null,
    allowRemoteImages,
  };

  const instance: TabInstance<MarkdownTabState> = {
    serialize: () => {
      doc.flush();
      const cursor = currentCursor();
      const scrollTop = live ? scroller.scrollTop : (source?.scroller.scrollTop ?? pendingScroll);
      return markdownTabStateSchema.parse({
        ...tabState,
        ...doc.state,
        ...(cursor ? { selection: cursor } : {}),
        ...(scrollTop !== null && scrollTop !== undefined
          ? { scrollTop: Math.max(0, scrollTop) }
          : {}),
      });
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (symbolTimer !== null) clearTimeout(symbolTimer);
      if (countTimer !== null) clearTimeout(countTimer);
      if (typewriterFrame !== null) cancelAnimationFrame(typewriterFrame);
      doc.dispose();
      for (const off of offs) off();
      imageListeners.clear();
      releaseTheme();
      clearCount();
      controllers.delete(instance);
      if (live) {
        // Keep the live editor's text for anything that reads it while it closes.
        lastText = live.getMarkdown();
      }
      void ready.then(unmount).finally(() => root.remove());
    },
    close: () => doc.close(),
    focus: () => {
      if (live) live.view.focus();
      else if (source) source.focus();
      else pendingFocus = true;
    },
    layout: () => {
      source?.view.requestMeasure();
    },
    // The edit menu, with spelling suggestions where a word is misspelled.
    contextMenu: () => 'edit',
    isDirty: () => doc.isDirty(),
    save: async () => {
      if (!canSave()) return false;
      const text = getText();
      return finishSave(await doc.save(text), text);
    },
    saveAs: async () => {
      if (!canSave()) return false;
      const text = getText();
      return finishSave(await doc.saveAs(text, 'markdown'), text);
    },
    getText,
    getPath: () => doc.path,
    getSymbols: () => {
      const text = getText();
      if (text !== symbolsText) {
        symbolsText = text;
        symbols = extractHeadings(text);
      }
      return symbols;
    },
    reveal: (location: TextLocation) => {
      const target = { line: location.line, column: location.column ?? 1 };
      if (!live && !source) {
        pendingCursor = target;
        return;
      }
      revealIn(target);
      instance.focus?.();
    },
  };
  controllers.set(instance, controller);
  return instance;
}
