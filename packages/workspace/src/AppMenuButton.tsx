import { useEffect, useRef } from 'react';
import { SvgIcon } from './SvgIcon';

/**
 * True for a keydown that should open the application menu: F10 with no
 * modifier, not already handled, and not typed into a terminal, which
 * sends F10 to the program running in it.
 */
export function isAppMenuKey(event: KeyboardEvent): boolean {
  if (event.key !== 'F10' || event.defaultPrevented) return false;
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
  const target = event.target;
  return !(target instanceof Element && target.closest('.xterm'));
}

/**
 * The title bar button that opens the application menu on Windows, where
 * the window draws no menu bar. F10 opens the same menu below the button.
 */
export function AppMenuButton({
  label,
  onOpen,
}: {
  readonly label: string;
  readonly onOpen: (x: number, y: number) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const open = (): void => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) onOpen(rect.left, rect.bottom);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isAppMenuKey(event)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpen]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className="kd-titlebar-menu"
      aria-label={label}
      aria-haspopup="menu"
      aria-keyshortcuts="F10"
      title={label}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onOpen(rect.left, rect.bottom);
      }}
    >
      <SvgIcon name="menu" size={16} />
    </button>
  );
}
