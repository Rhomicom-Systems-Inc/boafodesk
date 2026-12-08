import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  type WorkbenchController,
  type WorkbenchState,
} from './controller';
import { installContextMenu } from './context-menu';

const RESIZE_STEP = 16;

/** One button per sidebar view. The pressed button's view is the one shown. */
export function ActivityBar({
  controller,
  state,
}: {
  controller: WorkbenchController;
  state: WorkbenchState;
}) {
  return (
    <nav className="kd-activitybar" aria-label={controller.t('activityBar')}>
      {controller.sidebarViews.map((view) => {
        const title = controller.translateKey(view.titleKey);
        const pressed = state.sidebarView === view.id;
        return (
          <button
            key={view.id}
            type="button"
            className="kd-activity-button"
            aria-pressed={pressed}
            title={title}
            onClick={() => {
              if (pressed) controller.toggleSidebar();
              else controller.showSidebarView(view.id);
            }}
          >
            <span className="kd-activity-label">{title}</span>
          </button>
        );
      })}
    </nav>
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

  // Text fields get the edit menu. Chromium raises it, except for Shift+F10 on macOS.
  useEffect(() => {
    if (!hostRef.current) return;
    return installContextMenu(hostRef.current, {
      resolve: () => 'edit',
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
