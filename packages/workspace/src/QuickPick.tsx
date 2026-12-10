import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { QuickPickRequest } from './controller';
import { QuickPickModel, type QuickPickState } from './quick-pick-model';

export interface QuickPickProps {
  readonly request: QuickPickRequest;
  /** Translates a key in the workspace namespace. */
  readonly t: (key: string, values?: Record<string, string | number>) => string;
}

/**
 * A modal filter box over a list: the combobox and listbox pattern. Focus
 * stays in the text field; arrow keys move the highlight, Enter picks it,
 * Escape or a click outside cancels. Focus returns to where it was.
 */
export function QuickPick({ request, t }: QuickPickProps) {
  const modelRef = useRef<QuickPickModel<unknown> | null>(null);
  const [state, setState] = useState<QuickPickState<unknown>>(() => ({
    query: request.options.initialQuery ?? '',
    items: [],
    active: -1,
    loading: true,
    error: null,
  }));
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (index: number): string => `${baseId}-option-${index}`;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const live = new QuickPickModel(request.options, setState);
    modelRef.current = live;
    live.start();
    inputRef.current?.focus();
    return () => {
      live.dispose();
      modelRef.current = null;
      // A picked command may already have moved focus, for example into a new
      // table cell. Focusing the old element again would undo that.
      const active = document.activeElement;
      const focusLost = active === null || active === document.body;
      if (previous?.isConnected && focusLost) previous.focus();
    };
  }, [request]);

  useEffect(() => {
    if (state.active < 0) return;
    listRef.current
      ?.querySelector(`#${CSS.escape(optionId(state.active))}`)
      ?.scrollIntoView({ block: 'nearest' });
  });

  const pick = (index: number): void => {
    const item = state.items[index];
    if (item) request.resolve(item.value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const current = modelRef.current;
    if (!current) return;
    switch (event.key) {
      case 'ArrowDown':
        current.move(1);
        break;
      case 'ArrowUp':
        current.move(-1);
        break;
      case 'PageDown':
        current.move(10);
        break;
      case 'PageUp':
        current.move(-10);
        break;
      case 'Enter': {
        // Ignored while loading: the list still shows the last query's items.
        const item = current.acceptable();
        if (item) request.resolve(item.value);
        break;
      }
      case 'Escape':
        request.resolve(null);
        break;
      case 'Tab':
        // A modal keeps focus inside; the list is reached with the arrow keys.
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const placeholder = request.options.placeholder;
  let notice: string | null = null;
  if (state.error !== null) notice = t('quickPickError', { message: state.error });
  else if (!state.loading && state.items.length === 0) notice = t('quickPickEmpty');

  return createPortal(
    <div
      className="kd-quickpick-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) request.resolve(null);
      }}
    >
      <div className="kd-quickpick" role="dialog" aria-modal="true" aria-label={placeholder}>
        <input
          ref={inputRef}
          className="kd-quickpick-input"
          type="text"
          role="combobox"
          aria-label={placeholder}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={state.active >= 0 ? optionId(state.active) : undefined}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          value={state.query}
          onChange={(event) => modelRef.current?.setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <ul
          ref={listRef}
          id={listId}
          className="kd-quickpick-list"
          role="listbox"
          aria-label={placeholder}
        >
          {state.items.map((item, index) => (
            <li
              key={index}
              id={optionId(index)}
              role="option"
              aria-selected={index === state.active}
              className="kd-quickpick-option"
              onMouseMove={() => {
                if (index !== state.active) modelRef.current?.setActive(index);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(index)}
            >
              <span className="kd-quickpick-label">{item.label}</span>
              {item.detail !== undefined && (
                <span className="kd-quickpick-detail">{item.detail}</span>
              )}
            </li>
          ))}
        </ul>
        <div className="kd-quickpick-notice" role="status">
          {notice}
        </div>
      </div>
    </div>,
    document.body,
  );
}
