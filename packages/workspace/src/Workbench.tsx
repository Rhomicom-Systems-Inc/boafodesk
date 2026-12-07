import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  DockviewReact,
  themeDark,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import type { TabKind } from '@kentedesk/contracts';
import { WorkbenchController, type PanelParams, type WindowInfo } from './controller';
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
    { key: 'close', label: t('closeTab'), run: () => controller.close(tabId) },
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
  const [title, setTitle] = useState(api.title ?? '');
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const sub = api.onDidTitleChange((event) => setTitle(event.title));
    return () => sub.dispose();
  }, [api]);

  const closeMenu = useCallback((returnFocus: boolean) => {
    setMenuAnchor(null);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  const stop = (event: { stopPropagation(): void }): void => event.stopPropagation();

  return (
    <div
      className="kd-tab"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuAnchor(buttonRef.current);
      }}
    >
      <span className="kd-tab-title">{title}</span>
      {params.dirty === true && (
        <span className="kd-tab-dirty" role="img" aria-label={t('unsaved')} title={t('unsaved')}>
          ●
        </span>
      )}
      <button
        ref={buttonRef}
        type="button"
        className="kd-tab-button"
        aria-label={t('tabActions', { title })}
        aria-haspopup="menu"
        aria-expanded={menuAnchor !== null}
        onPointerDown={stop}
        onMouseDown={stop}
        onClick={(event) => {
          const button = event.currentTarget;
          setMenuAnchor((open) => (open ? null : button));
        }}
      >
        ⋮
      </button>
      <button
        type="button"
        className="kd-tab-button"
        aria-label={t('closeTabNamed', { title })}
        onPointerDown={stop}
        onMouseDown={stop}
        onClick={() => api.close()}
      >
        ×
      </button>
      {menuAnchor && <TabMenu anchor={menuAnchor} tabId={params.tabId} onDone={closeMenu} />}
    </div>
  );
}

const components = { tab: TabPanel };

export interface WorkbenchProps {
  readonly kinds: ReadonlyMap<string, TabKind<unknown>>;
  readonly translate: Translate;
  /** Extra content for the right side of the status bar. */
  readonly status?: ReactNode;
  /** Shown above the toolbar, such as a notice. */
  readonly banner?: ReactNode;
  /** Name of the app, as the page's level-one heading for assistive technology. */
  readonly heading: string;
}

/** The tab area of one window: a dockview layout whose panels are registered tab kinds. */
export function Workbench({ kinds, translate, status, banner, heading }: WorkbenchProps) {
  const [message, setMessage] = useState<string | null>(null);
  const controller = useMemo(
    () => new WorkbenchController(kinds, translate, setMessage),
    [kinds, translate],
  );

  useEffect(() => controller.connect(), [controller]);

  const onReady = useCallback(
    (event: DockviewReadyEvent) => controller.setApi(event.api),
    [controller],
  );

  return (
    <ControllerContext.Provider value={controller}>
      <div className="kd-workbench">
        <h1 className="kd-visually-hidden">{heading}</h1>
        {banner}
        <div className="kd-toolbar" role="toolbar" aria-label={controller.t('toolbar')}>
          {[...kinds.values()].map((kind) => (
            <button
              key={kind.id}
              type="button"
              className="kd-toolbar-button"
              onClick={() => controller.open(kind.id)}
            >
              {controller.t('newTab', { title: translate(kind.id, kind.titleKey) })}
            </button>
          ))}
        </div>
        <main className="kd-dock">
          <DockviewReact
            theme={themeDark}
            components={components}
            defaultTabComponent={TabHeader}
            defaultRenderer="always"
            disableFloatingGroups
            onReady={onReady}
          />
        </main>
        <footer className="kd-statusbar">
          <span role="status" className="kd-status-message">
            {message}
          </span>
          {status}
        </footer>
      </div>
    </ControllerContext.Provider>
  );
}
