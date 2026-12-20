import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type DockviewTheme,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type IWatermarkPanelProps,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import {
  type Command,
  type FileHandler,
  type SettingDefinition,
  type SidebarView,
  type TabKind,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import { BRAND_LOGO_DATA_URI } from '@boafodesk/ui/icons';
import { AppMenuButton } from './AppMenuButton';
import { installContextMenu } from './context-menu';
import { WorkbenchController, type PanelParams, type WindowInfo } from './controller';
import { buildNewMenuItems } from './new-menu';
import { PopupMenu, type PopupMenuItem } from './PopupMenu';
import { QuickPick } from './QuickPick';
import { ActivityBar, SidebarPanel } from './Sidebar';
import { SvgIcon } from './SvgIcon';
import { tabBadgeLabel } from './tab-badge';
import type { CloseRange } from './tab-close';
import { DEFAULT_TABS_MAX_ROWS, TABS_MAX_ROWS_KEY, TABS_WRAP_KEY } from './tab-settings';
import { followActiveTab, type TabStripFollower } from './tab-strip';
import type { Translate } from './translate';
import './workbench.css';

export const ControllerContext = createContext<WorkbenchController | null>(null);

function useController(): WorkbenchController {
  const controller = useContext(ControllerContext);
  if (!controller) throw new Error('Workbench parts must render inside <Workbench>');
  return controller;
}

function TabPanel({ params }: IDockviewPanelProps<PanelParams>) {
  const controller = useController();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    return controller.attach(params.tabId, ref.current);
  }, [controller, params.tabId]);
  useEffect(() => {
    if (!ref.current) return;
    return installContextMenu(ref.current, {
      resolve: (request) => controller.tabContextMenu(params.tabId, request),
      popup: controller.popupMenu,
      isMac: controller.isMac,
      onError: controller.reportError,
    });
  }, [controller, params.tabId]);
  return <div ref={ref} className="kd-panel" />;
}

function TabMenu({
  anchor,
  tabId,
  onDone,
}: {
  anchor: HTMLElement;
  tabId: string;
  onDone(returnFocus: boolean): void;
}) {
  const controller = useController();
  const { t } = controller;
  const [windows, setWindows] = useState<WindowInfo[]>([]);

  useEffect(() => {
    let live = true;
    controller
      .listWindows()
      .then((list) => {
        if (live) setWindows(list);
      })
      .catch((error: unknown) => console.error('Could not list windows:', error));
    return () => {
      live = false;
    };
  }, [controller]);

  const closeRange = (range: CloseRange) => () =>
    void controller.requestCloseRange(tabId, range).catch(controller.reportError);
  const { left, right } = controller.tabNeighbors(tabId);
  const path = controller.tabFilePath(tabId);
  const fileItems: PopupMenuItem[] =
    path === null
      ? []
      : [
          {
            key: 'reveal',
            label: t(controller.isMac ? 'revealInFinder' : 'showInFolder'),
            run: () => void controller.revealPath(path).catch(controller.reportError),
          },
          {
            key: 'open-with',
            label: t('openWith'),
            run: () => void controller.openFileWith(path).catch(controller.reportError),
          },
          {
            key: 'copy-path',
            label: t('copyPath'),
            run: () => void controller.copyPath(path).catch(controller.reportError),
          },
          { key: 'separator-file', separator: true },
        ];
  const items: PopupMenuItem[] = [
    { key: 'close', label: t('close'), shortcut: 'Del', run: closeRange('one') },
    {
      key: 'close-others',
      label: t('closeOthers'),
      disabled: left + right === 0,
      run: closeRange('others'),
    },
    { key: 'close-left', label: t('closeLeft'), disabled: left === 0, run: closeRange('left') },
    { key: 'close-right', label: t('closeRight'), disabled: right === 0, run: closeRange('right') },
    { key: 'close-all', label: t('closeAll'), run: closeRange('all') },
    { key: 'separator', separator: true },
    ...fileItems,
    ...(controller.isPreviewTab(tabId)
      ? [{ key: 'keep-open', label: t('keepOpen'), run: () => controller.keepTabOpen(tabId) }]
      : []),
    ...(controller.canDuplicate(tabId)
      ? [
          {
            key: 'duplicate',
            label: t('duplicateTab'),
            run: () => void controller.duplicateTab(tabId).catch(controller.reportError),
          },
        ]
      : []),
    {
      key: 'rename',
      label: t('renameTab'),
      run: () => void controller.promptRenameTab(tabId).catch(controller.reportError),
    },
    { key: 'separator-rename', separator: true },
    {
      key: 'new',
      label: t('moveToNewWindow'),
      run: () => void controller.move(tabId, 'new'),
    },
    ...windows.map((w) => ({
      key: `window-${w.windowId}`,
      label: t('moveToWindow', { id: w.windowId }),
      run: () => void controller.move(tabId, w.windowId),
    })),
    {
      key: 'merge',
      label: t('mergeWindows'),
      disabled: windows.length === 0,
      run: () => void controller.mergeWindows().catch(controller.reportError),
    },
  ];

  return <PopupMenu anchor={anchor} label={t('tabMenu')} items={items} onDone={onDone} />;
}

export function TabHeader({ api, params }: IDockviewPanelHeaderProps<PanelParams>) {
  const controller = useController();
  const { t } = controller;
  // Read through a store so a title set while the tab mounts is not missed.
  const subscribeTitle = useCallback(
    (onChange: () => void) => {
      const sub = api.onDidTitleChange(onChange);
      return () => sub.dispose();
    },
    [api],
  );
  const title = useSyncExternalStore(subscribeTitle, () => api.title ?? '');
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLSpanElement>(null);

  const close = useCallback(
    () => void controller.requestClose(params.tabId).catch(controller.reportError),
    [controller, params.tabId],
  );

  // A role="tab" element must not hold focusable controls, so the actions and
  // close icons are mouse-only and the tab itself takes the keyboard:
  // Delete closes it, Shift+F10 or the context menu key opens its menu.
  useEffect(() => {
    const overflow = rootRef.current?.closest<HTMLElement>('.dv-tabs-overflow-container');
    if (overflow && !overflow.hasAttribute('tabindex')) overflow.tabIndex = 0;
    const tab = rootRef.current?.closest<HTMLElement>('[role="tab"]');
    if (!tab) return;
    tab.setAttribute('aria-keyshortcuts', 'Delete Shift+F10');
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Delete') {
        event.preventDefault();
        close();
      } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        setMenuAnchor(actionsRef.current);
      }
    };
    tab.addEventListener('keydown', onKeyDown);
    return () => {
      tab.removeEventListener('keydown', onKeyDown);
      tab.removeAttribute('aria-keyshortcuts');
    };
  }, [close]);

  // dockview names the tab with aria-label, so text inside the tab is not read out.
  useEffect(() => {
    const tab = rootRef.current?.closest<HTMLElement>('[role="tab"]');
    if (!tab || params.preview !== true) return;
    tab.setAttribute('aria-description', t('previewTab'));
    return () => tab.removeAttribute('aria-description');
  }, [params.preview, t]);

  const closeMenu = useCallback((returnFocus: boolean) => {
    setMenuAnchor(null);
    if (returnFocus) rootRef.current?.closest<HTMLElement>('[role="tab"]')?.focus();
  }, []);

  const stop = (event: { stopPropagation(): void }): void => event.stopPropagation();
  const kindId = params.kindId ?? controller.tabKindId(params.tabId);
  // The badge follows the kind's title, so a renamed code tab keeps its file type.
  const badge = tabBadgeLabel(kindId, controller.tabKindTitle(params.tabId) ?? title);

  return (
    <div
      ref={rootRef}
      className={`kd-tab${params.preview === true ? ' kd-tab-preview' : ''}`}
      title={params.preview === true ? t('previewTabHint') : undefined}
      data-menu-open={menuAnchor ? 'true' : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.defaultPrevented || menuAnchor !== null || !api.isActive) {
          return;
        }
        if (event.target instanceof Element && event.target.closest('.kd-tab-button, .kd-menu')) {
          return;
        }
        controller.focusActiveTab(params.tabId);
      }}
      onDoubleClick={(event) => {
        if (event.target instanceof Element && event.target.closest('.kd-tab-button, .kd-menu')) {
          return;
        }
        controller.keepTabOpen(params.tabId);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuAnchor(actionsRef.current);
      }}
    >
      <span className="kd-tab-badge" data-badge={badge} aria-hidden="true" />
      <span className="kd-tab-title">{title}</span>
      {params.dirty === true && (
        <span className="kd-tab-dirty" role="img" aria-label={t('unsaved')} title={t('unsaved')}>
          ●
        </span>
      )}
      <span
        ref={actionsRef}
        className="kd-tab-button kd-tab-actions-btn"
        aria-hidden="true"
        title={t('tabActions', { title })}
        onPointerDown={stop}
        onMouseDown={stop}
        onClick={(event) => {
          event.stopPropagation();
          const icon = event.currentTarget;
          setMenuAnchor((open) => (open ? null : icon));
        }}
      >
        <SvgIcon name="moreVertical" size={12} />
      </span>
      <span
        className="kd-tab-button kd-tab-close-btn"
        aria-hidden="true"
        title={t('closeTabNamed', { title })}
        onPointerDown={stop}
        onMouseDown={stop}
        onClick={(event) => {
          event.stopPropagation();
          close();
        }}
      >
        <SvgIcon name="close" size={12} />
      </span>
      {menuAnchor && <TabMenu anchor={menuAnchor} tabId={params.tabId} onDone={closeMenu} />}
    </div>
  );
}

/** The group's "All tabs" button: lists every tab, including those past the row limit. */
function AllTabsButton({ panels, activePanel }: IDockviewHeaderActionsProps) {
  const controller = useController();
  const { t } = controller;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onDone = useCallback((returnFocus: boolean) => {
    setAnchor(null);
    if (returnFocus) buttonRef.current?.focus();
  }, []);
  if (panels.length < 2) return null;
  const items: PopupMenuItem[] = panels.map((panel) => ({
    key: panel.id,
    label: panel.title ?? panel.id,
    current: panel.id === activePanel?.id,
    run: () => panel.api.setActive(),
  }));
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="kd-tabbar-action kd-all-tabs"
        aria-label={t('allTabs')}
        title={t('allTabs')}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          const button = event.currentTarget;
          setAnchor((open) => (open ? null : button));
        }}
      >
        <SvgIcon name="chevronDown" size={14} />
      </button>
      {anchor && (
        <PopupMenu
          anchor={anchor}
          label={t('allTabsMenu')}
          items={items}
          align="end"
          onDone={onDone}
        />
      )}
    </>
  );
}

/** Right-side tab bar header actions: a `+` menu to open new tabs and the All tabs button. */
function TabBarActions(props: IDockviewHeaderActionsProps) {
  const controller = useController();
  const { t } = controller;
  const [newAnchor, setNewAnchor] = useState<HTMLElement | null>(null);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const onNewDone = useCallback((returnFocus: boolean) => {
    setNewAnchor(null);
    if (returnFocus) newButtonRef.current?.focus();
  }, []);
  const newItems = buildNewMenuItems(controller, () => props.group.api.setActive());
  const rootRef = useRef<HTMLDivElement>(null);
  useActiveTabInView(controller, props.group, rootRef);

  return (
    <div ref={rootRef} className="kd-tabbar-actions">
      {newItems.length > 0 && (
        <>
          <button
            ref={newButtonRef}
            type="button"
            className="kd-tabbar-action kd-new-tab-button"
            aria-label={t('newTabMenu')}
            title={t('newTabMenu')}
            aria-haspopup="menu"
            aria-expanded={newAnchor !== null}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              const button = event.currentTarget;
              setNewAnchor((open) => (open ? null : button));
            }}
          >
            <SvgIcon name="plus" size={14} />
          </button>
          {newAnchor && (
            <PopupMenu
              anchor={newAnchor}
              label={t('newMenuLabel')}
              items={newItems}
              align="end"
              onDone={onNewDone}
            />
          )}
        </>
      )}
      <AllTabsButton {...props} />
    </div>
  );
}

/** Reads a setting and follows its changes. Without its definition (as in some tests) gives the fallback. */
function useSetting<T>(controller: WorkbenchController, key: string, fallback: T): T {
  const subscribe = useCallback(
    (onChange: () => void) => controller.settings.onChange(key, onChange),
    [controller, key],
  );
  const read = useCallback(
    () => (controller.config.settings.has(key) ? controller.settings.get<T>(key) : fallback),
    [controller, key, fallback],
  );
  return useSyncExternalStore(subscribe, read);
}

/** Keeps the active tab of the strip that `partRef` sits beside in view. */
function useActiveTabInView(
  controller: WorkbenchController,
  group: IDockviewHeaderActionsProps['group'],
  partRef: RefObject<HTMLElement | null>,
): void {
  const wrap = useSetting(controller, TABS_WRAP_KEY, true);
  const maxRows = useSetting(controller, TABS_MAX_ROWS_KEY, DEFAULT_TABS_MAX_ROWS);
  const followerRef = useRef<TabStripFollower | null>(null);
  useEffect(() => {
    const strip = partRef.current
      ?.closest('.dv-tabs-and-actions-container')
      ?.querySelector<HTMLElement>('.dv-tabs-container');
    if (!strip) return;
    const follower = followActiveTab(strip);
    followerRef.current = follower;
    return () => {
      followerRef.current = null;
      follower.dispose();
    };
  }, [partRef]);
  // A tab picked again while active, such as from the file tree, sends no change.
  useEffect(
    () =>
      controller.onRevealTab((tabId) => {
        if (group.activePanel?.id === tabId) followerRef.current?.reveal();
      }),
    [controller, group],
  );
  // The strip lays its tabs out again, so where the user had scrolled to is gone.
  useEffect(() => followerRef.current?.reveal(), [wrap, maxRows]);
}

function Watermark(_props: IWatermarkPanelProps) {
  const controller = useController();
  return (
    <div className="kd-watermark">
      <div className="kd-watermark-card">
        <img
          className="kd-watermark-logo"
          src={BRAND_LOGO_DATA_URI}
          alt=""
          aria-hidden="true"
          width={48}
          height={48}
        />
        <span className="kd-watermark-text">{controller.t('noTabs')}</span>
      </div>
    </div>
  );
}

function isLeftStatusItem(id: string): boolean {
  return id.startsWith('editor-') || id.startsWith('terminal.');
}

const components = { tab: TabPanel };

/** Colors come from the --kd-* tokens, so one theme object serves every app theme. */
const dockviewTheme: DockviewTheme = { name: 'kd', className: 'kd-dockview-theme' };

const emptyCommands: ReadonlyMap<string, Command> = new Map();
const emptyViews: ReadonlyMap<string, SidebarView> = new Map();
const emptySettings: ReadonlyMap<string, SettingDefinition> = new Map();
const emptyHandlers: readonly FileHandler[] = [];
const emptyActivations: NonNullable<WorkbenchProps['activations']> = [];

export interface WorkbenchProps {
  readonly kinds: ReadonlyMap<string, TabKind<unknown>>;
  readonly commands?: ReadonlyMap<string, Command>;
  readonly fileHandlers?: readonly FileHandler[];
  readonly sidebarViews?: ReadonlyMap<string, SidebarView>;
  /** Settings registered in the renderer, for their defaults and schemas. */
  readonly settings?: ReadonlyMap<string, SettingDefinition>;
  readonly translate: Translate;
  /** Extra content for the right side of the status bar. */
  readonly status?: ReactNode;
  /** Shown above the main body, such as a notice. */
  readonly banner?: ReactNode;
  /** Name of the app, as the page's level-one heading for assistive technology. */
  readonly heading: string;
  /** Module activate() hooks, run once the services exist. */
  readonly activations?: readonly ((services: WorkbenchServices) => (() => void) | void)[];
}

/**
 * One window's workbench: activity bar and sidebar, the dockview
 * tab area, the status bar and the quick pick.
 */
export function Workbench({
  kinds,
  commands = emptyCommands,
  fileHandlers = emptyHandlers,
  sidebarViews = emptyViews,
  settings = emptySettings,
  translate,
  status,
  banner,
  heading,
  activations = emptyActivations,
}: WorkbenchProps) {
  const controller = useMemo(
    () =>
      new WorkbenchController({ kinds, commands, fileHandlers, sidebarViews, settings, translate }),
    [kinds, commands, fileHandlers, sidebarViews, settings, translate],
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => controller.connect(), [controller]);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    for (const activate of activations) {
      try {
        const cleanup = activate(controller.services);
        if (cleanup) cleanups.push(cleanup);
      } catch (error) {
        controller.reportError(error);
      }
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [controller, activations]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => controller.handleKeyDown(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller]);

  const onReady = useCallback(
    (event: DockviewReadyEvent) => controller.setApi(event.api),
    [controller],
  );
  const showAppMenu = useCallback(
    (x: number, y: number) => controller.showAppMenu(x, y),
    [controller],
  );

  // Files dropped where no tab took them open in the right tab kind.
  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented) return;
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    controller.openDropped(files).catch(controller.reportError);
  };

  const focusMode = state.distractionFree;
  const tabsWrap = useSetting(controller, TABS_WRAP_KEY, true);
  const tabsMaxRows = useSetting(controller, TABS_MAX_ROWS_KEY, DEFAULT_TABS_MAX_ROWS);
  const windowTitle = state.activeTabTitle ? `${state.activeTabTitle} · ${heading}` : heading;
  const integratedTitlebar = controller.platform === 'darwin' || controller.platform === 'win32';
  const leftStatusItems = state.statusItems.filter(([id]) => isLeftStatusItem(id));
  const rightStatusItems = state.statusItems.filter(([id]) => !isLeftStatusItem(id));

  useEffect(() => {
    document.title = windowTitle;
  }, [windowTitle]);

  return (
    <ControllerContext.Provider value={controller}>
      <div
        className={`kd-workbench${focusMode ? ' kd-distraction-free' : ''}${tabsWrap ? ' kd-tabs-wrap' : ''}`}
        style={{ '--workspace-tab-rows': tabsMaxRows } as CSSProperties}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <h1 className="kd-visually-hidden">{heading}</h1>
        {integratedTitlebar && (
          <header
            className={`kd-titlebar ${controller.platform === 'darwin' ? 'kd-titlebar-mac' : 'kd-titlebar-win'}`}
          >
            {controller.platform === 'win32' && (
              <AppMenuButton label={controller.t('appMenu')} onOpen={showAppMenu} />
            )}
            <span className="kd-titlebar-title">{windowTitle}</span>
          </header>
        )}
        {!focusMode && <div className="kd-kente-band" aria-hidden="true" />}
        {banner}
        <div className="kd-body">
          {!focusMode && <ActivityBar controller={controller} state={state} />}
          {!focusMode && state.sidebarView !== null && (
            <SidebarPanel
              controller={controller}
              viewId={state.sidebarView}
              width={state.sidebarWidth}
            />
          )}
          <main className="kd-dock">
            <DockviewReact
              theme={dockviewTheme}
              components={components}
              defaultTabComponent={TabHeader}
              rightHeaderActionsComponent={TabBarActions}
              watermarkComponent={Watermark}
              defaultRenderer="always"
              disableFloatingGroups
              onReady={onReady}
            />
          </main>
        </div>
        <footer className="kd-statusbar" hidden={focusMode}>
          <div className="kd-statusbar-left kd-status-group">
            <span role="status" className="kd-status-message">
              {state.message}
            </span>
            {leftStatusItems.map(([id, text]) => (
              <span key={id} className="kd-status-item" data-status-item={id}>
                {text}
              </span>
            ))}
          </div>
          <div className="kd-statusbar-right kd-status-group">
            {rightStatusItems.map(([id, text]) => (
              <span key={id} className="kd-status-item" data-status-item={id}>
                {text}
              </span>
            ))}
            {status}
          </div>
        </footer>
        {state.quickPick && (
          <QuickPick key={state.quickPick.id} request={state.quickPick} t={controller.t} />
        )}
      </div>
    </ControllerContext.Provider>
  );
}
