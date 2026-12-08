import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  DockviewReact,
  type DockviewReadyEvent,
  type DockviewTheme,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type IWatermarkPanelProps,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import type {
  Command,
  FileHandler,
  SettingDefinition,
  SidebarView,
  TabKind,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { CODE_KIND_ID, MARKDOWN_KIND_ID } from './commands';
import { WorkbenchController, type PanelParams, type WindowInfo } from './controller';
import { QuickPick } from './QuickPick';
import { ActivityBar, SidebarPanel } from './Sidebar';
import type { Translate } from './translate';
import './workbench.css';

const ControllerContext = createContext<WorkbenchController | null>(null);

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
  return <div ref={ref} className="kd-panel" />;
}

interface MenuItem {
  key: string;
  label: string;
  run(): void;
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
  const menuRef = useRef<HTMLDivElement>(null);
  const rect = anchor.getBoundingClientRect();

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

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) onDone(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [onDone]);

  const items: MenuItem[] = [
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
      key: 'close',
      label: t('closeTab'),
      run: () => void controller.requestClose(tabId).catch(controller.reportError),
    },
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const buttons = [
      ...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const focusAt = (i: number): void => buttons[(i + buttons.length) % buttons.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        focusAt(index - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(buttons.length - 1);
        break;
      case 'Escape':
        onDone(true);
        break;
      case 'Tab':
        onDone(false);
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('tabMenu')}
      className="kd-menu"
      style={{ top: rect.bottom + 2, left: rect.left }}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="kd-menu-item"
          onClick={() => {
            onDone(false);
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

function TabHeader({ api, params }: IDockviewPanelHeaderProps<PanelParams>) {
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

  const closeMenu = useCallback((returnFocus: boolean) => {
    setMenuAnchor(null);
    if (returnFocus) rootRef.current?.closest<HTMLElement>('[role="tab"]')?.focus();
  }, []);

  const stop = (event: { stopPropagation(): void }): void => event.stopPropagation();

  return (
    <div
      ref={rootRef}
      className="kd-tab"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuAnchor(actionsRef.current);
      }}
    >
      <span className="kd-tab-title">{title}</span>
      {params.dirty === true && (
        <span className="kd-tab-dirty" role="img" aria-label={t('unsaved')} title={t('unsaved')}>
          ●
        </span>
      )}
      <span
        ref={actionsRef}
        className="kd-tab-button"
        aria-hidden="true"
        title={t('tabActions', { title })}
        onPointerDown={stop}
        onMouseDown={stop}
        onClick={(event) => {
          const icon = event.currentTarget;
          setMenuAnchor((open) => (open ? null : icon));
        }}
      >
        ⋮
      </span>
      <span
        className="kd-tab-button"
        aria-hidden="true"
        title={t('closeTabNamed', { title })}
        onPointerDown={stop}
        onMouseDown={stop}
        onClick={close}
      >
        ×
      </span>
      {menuAnchor && <TabMenu anchor={menuAnchor} tabId={params.tabId} onDone={closeMenu} />}
    </div>
  );
}

function Watermark(_props: IWatermarkPanelProps) {
  const controller = useController();
  return (
    <div className="kd-watermark">
      <span>{controller.t('noTabs')}</span>
    </div>
  );
}

const components = { tab: TabPanel };

/** Colors come from the --kd-* tokens, so one theme object serves every app theme. */
const dockviewTheme: DockviewTheme = { name: 'kd', className: 'kd-dockview-theme' };

/**
 * Kinds without a generic New button: 'text' only serves tab moves and
 * tests, and Markdown and code tabs have their own commands.
 */
// An SSH tab needs a target, so the toolbar offers quick connect for it.
// Settings has its own command, which focuses an open Settings tab.
const HIDDEN_KINDS = new Set(['text', MARKDOWN_KIND_ID, CODE_KIND_ID, 'ssh', 'settings']);
const NEW_COMMANDS = [
  'workspace.newMarkdown',
  'workspace.newCode',
  'ssh.quickConnect',
  'settings.open',
];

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
  /** Shown above the toolbar, such as a notice. */
  readonly banner?: ReactNode;
  /** Name of the app, as the page's level-one heading for assistive technology. */
  readonly heading: string;
  /** Module activate() hooks, run once the services exist. */
  readonly activations?: readonly ((services: WorkbenchServices) => (() => void) | void)[];
}

/**
 * One window's workbench: toolbar, activity bar and sidebar, the dockview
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

  const newCommands = NEW_COMMANDS.map((id) => controller.commands.get(id)).filter(
    (command): command is Command => command !== undefined && controller.isEnabled(command),
  );
  const newKinds = [...kinds.values()].filter((kind) => !HIDDEN_KINDS.has(kind.id));
  const focusMode = state.distractionFree;

  return (
    <ControllerContext.Provider value={controller}>
      <div
        className={`kd-workbench${focusMode ? ' kd-distraction-free' : ''}`}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <h1 className="kd-visually-hidden">{heading}</h1>
        {banner}
        {!focusMode && (
          <div className="kd-toolbar" role="toolbar" aria-label={controller.t('toolbar')}>
            {newCommands.map((command) => (
              <button
                key={command.id}
                type="button"
                className="kd-toolbar-button"
                onClick={() => void controller.runCommand(command.id).catch(controller.reportError)}
              >
                {controller.translateKey(command.titleKey)}
              </button>
            ))}
            {newKinds.map((kind) => (
              <button
                key={kind.id}
                type="button"
                className="kd-toolbar-button"
                onClick={() => controller.open(kind.id)}
              >
                {controller.t('newTab', { title: controller.kindTitle(kind) })}
              </button>
            ))}
          </div>
        )}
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
              watermarkComponent={Watermark}
              defaultRenderer="always"
              disableFloatingGroups
              onReady={onReady}
            />
          </main>
        </div>
        <footer className="kd-statusbar" hidden={focusMode}>
          <span role="status" className="kd-status-message">
            {state.message}
          </span>
          {state.statusItems.map(([id, text]) => (
            <span key={id} className="kd-status-item" data-status-item={id}>
              {text}
            </span>
          ))}
          {status}
        </footer>
        {state.quickPick && (
          <QuickPick key={state.quickPick.id} request={state.quickPick} t={controller.t} />
        )}
      </div>
    </ControllerContext.Provider>
  );
}
