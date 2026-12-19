import { useEffect, useRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

export type PopupMenuItem =
  | {
      readonly key: string;
      readonly label: string;
      readonly shortcut?: string;
      readonly disabled?: boolean;
      /** Marks the item for the current choice, such as the active tab; it takes focus first. */
      readonly current?: boolean;
      run(): void;
    }
  | { readonly key: string; readonly separator: true };

const ENABLED_ITEM = '[role="menuitem"]:not(:disabled)';

/**
 * A menu of buttons anchored to a trigger element. Arrow keys, Home and End
 * move between items, Escape closes and returns focus, Tab closes.
 * `align: 'end'` lines the menu up with the anchor's right edge when placed
 * below. `placement: 'right-end'` opens beside the anchor, aligned with its
 * bottom edge (and clamped into the viewport when space above is short).
 */
export function PopupMenu({
  anchor,
  label,
  items,
  align = 'start',
  placement = 'below',
  onDone,
}: {
  anchor: HTMLElement;
  label: string;
  items: readonly PopupMenuItem[];
  align?: 'start' | 'end';
  placement?: 'below' | 'right-end';
  onDone(returnFocus: boolean): void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const rect = anchor.getBoundingClientRect();

  useEffect(() => {
    const menu = menuRef.current;
    const current = menu?.querySelector<HTMLElement>(`${ENABLED_ITEM}[aria-current="true"]`);
    (current ?? menu?.querySelector<HTMLElement>(ENABLED_ITEM))?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !anchor.contains(target)) onDone(false);
    };
    const onResize = (): void => onDone(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, onDone]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_ITEM) ?? [])];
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

  let style: {
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    maxHeight: number | string;
  };
  if (placement === 'right-end') {
    const desiredHeight = 400;
    const naturalBottom = Math.max(8, window.innerHeight - rect.bottom);
    const available = window.innerHeight - naturalBottom - 8;
    const bottom =
      available < desiredHeight
        ? Math.max(8, window.innerHeight - 8 - desiredHeight)
        : naturalBottom;
    const maxHeight = Math.max(120, window.innerHeight - bottom - 8);
    style = { left: rect.right + 4, bottom, maxHeight };
  } else {
    const top = rect.bottom + 2;
    style =
      align === 'end'
        ? {
            top,
            right: Math.max(0, window.innerWidth - rect.right),
            maxHeight: `calc(100vh - ${top + 8}px)`,
          }
        : { top, left: rect.left, maxHeight: `calc(100vh - ${top + 8}px)` };
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      className="kd-menu"
      style={style}
      onKeyDown={onKeyDown}
    >
      {items.map((item) =>
        'separator' in item ? (
          <div key={item.key} role="separator" className="kd-menu-separator" />
        ) : (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="kd-menu-item"
            disabled={item.disabled}
            aria-current={item.current === true ? 'true' : undefined}
            onClick={() => {
              onDone(false);
              item.run();
            }}
          >
            <span className="kd-menu-label">{item.label}</span>
            {item.shortcut !== undefined && (
              <span className="kd-menu-shortcut" aria-hidden="true">
                {item.shortcut}
              </span>
            )}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
