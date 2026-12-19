import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { Command } from '@boafodesk/contracts';
import type { IconName } from '@boafodesk/ui/icons';
import { formatAccelerator } from './accelerator';
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  type WorkbenchController,
  type WorkbenchState,
} from './controller';
import { installContextMenu } from './context-menu';
import { buildNewMenuItems } from './new-menu';
import { PopupMenu } from './PopupMenu';
import { SvgIcon } from './SvgIcon';

const RESIZE_STEP = 16;

const VIEW_ICONS: Readonly<Record<string, IconName>> = {
  'files.tree': 'files',
  'search.findInFiles': 'search',
  'ssh.sessions': 'sessions',
  'transfer.sftp': 'sftp',
  'workspace.outline': 'outline',
};

const ACTION_COMMAND_IDS = ['workspace.openFile', 'workspace.connectTo', 'settings.open'] as const;

const ACTION_ICONS: Readonly<Record<string, IconName>> = {
  'workspace.openFile': 'folderOpen',
  'workspace.connectTo': 'symlink',
  'settings.open': 'settings',
};

/** Sidebar view toggles at top, vertical utility rail (New, Open file, Connect to, Settings) at bottom. */
export function ActivityBar({
  controller,
  state,
}: {
  controller: WorkbenchController;
  state: WorkbenchState;
}) {
  const [newAnchor, setNewAnchor] = useState<HTMLElement | null>(null);
  const [activeActionIndex, setActiveActionIndex] = useState(0);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const closeNewMenu = useCallback((returnFocus: boolean) => {
    setNewAnchor(null);
    if (returnFocus) newButtonRef.current?.focus();
  }, []);

  const newItems = buildNewMenuItems(controller);
  const actionCommands = ACTION_COMMAND_IDS.map((id) => controller.commands.get(id)).filter(
    (command): command is Command => command !== undefined && controller.isEnabled(command),
  );
  const totalActions = (newItems.length > 0 ? 1 : 0) + actionCommands.length;
  const clampedActiveIndex = totalActions > 0 ? Math.min(activeActionIndex, totalActions - 1) : 0;

  const onToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const buttons = [
      ...(toolbarRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
    ];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const index = current >= 0 ? current : clampedActiveIndex;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % buttons.length;
        break;
      case 'ArrowUp':
        next = (index - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = buttons.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    setActiveActionIndex(next);
    buttons[next]?.focus();
  };

  let slot = 0;
  return (
    <div className="kd-activitybar">
      <nav className="kd-activitybar-views" aria-label={controller.t('activityBar')}>
        {controller.sidebarViews.map((view) => {
          const title = controller.translateKey(view.titleKey);
          const pressed = state.sidebarView === view.id;
          return (
            <button
              key={view.id}
              type="button"
              className="kd-activity-button"
              aria-label={title}
              aria-pressed={pressed}
              title={title}
              onClick={() => {
                if (pressed) controller.toggleSidebar();
                else controller.showSidebarView(view.id);
              }}
            >
              <SvgIcon name={VIEW_ICONS[view.id] ?? 'outline'} size={18} />
            </button>
          );
        })}
      </nav>
      {totalActions > 0 && (
        <div
          ref={toolbarRef}
          className="kd-activitybar-actions"
          role="toolbar"
          aria-orientation="vertical"
          aria-label={controller.t('toolbar')}
          onKeyDown={onToolbarKeyDown}
        >
          {newItems.length > 0 &&
            (() => {
              const idx = slot++;
              const label = controller.t('newMenu');
              return (
                <button
                  ref={newButtonRef}
                  type="button"
                  className="kd-activity-action-button"
                  tabIndex={idx === clampedActiveIndex ? 0 : -1}
                  aria-label={label}
                  title={label}
                  aria-haspopup="menu"
                  aria-expanded={newAnchor !== null}
                  onFocus={() => setActiveActionIndex(idx)}
                  onClick={(event) => {
                    const button = event.currentTarget;
                    setNewAnchor((open) => (open ? null : button));
                  }}
                >
                  <SvgIcon name="plus" size={18} />
                </button>
              );
            })()}
          {actionCommands.map((command) => {
            const idx = slot++;
            const label = controller.translateKey(command.titleKey);
            const shortcut = command.keybinding
              ? formatAccelerator(command.keybinding, controller.isMac)
              : '';
            const title = shortcut ? `${label} (${shortcut})` : label;
            return (
              <button
                key={command.id}
                type="button"
                className="kd-activity-action-button"
                tabIndex={idx === clampedActiveIndex ? 0 : -1}
                aria-label={label}
                title={title}
                onFocus={() => setActiveActionIndex(idx)}
                onClick={() => void controller.runCommand(command.id).catch(controller.reportError)}
              >
                <SvgIcon name={ACTION_ICONS[command.id] ?? 'plus'} size={18} />
              </button>
            );
          })}
        </div>
      )}
      {newAnchor && (
        <PopupMenu
          anchor={newAnchor}
          label={controller.t('newMenuLabel')}
          items={newItems}
          placement="right-end"
          onDone={closeNewMenu}
        />
      )}
    </div>
  );
}

/** The visible sidebar view, with a separator that resizes it by mouse or keyboard. */
export function SidebarPanel({
  controller,
  viewId,
  width,
}: {
  controller: WorkbenchController;
  viewId: string;
  width: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const view = controller.sidebarViews.find((candidate) => candidate.id === viewId);
  const title = view ? controller.translateKey(view.titleKey) : viewId;

  useEffect(() => {
    if (!hostRef.current) return;
    return controller.mountSidebarView(viewId, hostRef.current);
  }, [controller, viewId]);

  // The view's own menu, or the edit menu for text fields. Chromium raises
  // the edit menu, except for Shift+F10 on macOS.
  useEffect(() => {
    if (!hostRef.current) return;
    return installContextMenu(hostRef.current, {
      resolve: (request) => controller.sidebarContextMenu(request),
      popup: controller.popupMenu,
      isMac: controller.isMac,
      onError: controller.reportError,
    });
  }, [controller]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    const onMove = (move: globalThis.PointerEvent): void => {
      controller.setSidebarWidth(startWidth + move.clientX - startX);
    };
    const onUp = (): void => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next: Record<string, number> = {
      ArrowLeft: width - RESIZE_STEP,
      ArrowRight: width + RESIZE_STEP,
      Home: SIDEBAR_MIN_WIDTH,
      End: SIDEBAR_MAX_WIDTH,
    };
    const value = next[event.key];
    if (value === undefined) return;
    event.preventDefault();
    controller.setSidebarWidth(value);
  };

  return (
    <>
      <aside className="kd-sidebar" style={{ width }} aria-label={title}>
        <h2 className="kd-sidebar-title">{title}</h2>
        <div ref={hostRef} className="kd-sidebar-host" />
      </aside>
      <div
        className="kd-sidebar-resizer"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={controller.t('resizeSidebar')}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={width}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      />
    </>
  );
}
