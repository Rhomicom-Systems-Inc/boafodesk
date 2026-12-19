/**
 * Matches keyboard events against Electron accelerator strings, such as
 * "CmdOrCtrl+Shift+S", so commands can declare one keybinding that works the
 * same in the menu syntax and in the renderer.
 */

/** A parsed accelerator. Exactly one of `code` and `key` is set. */
export interface KeyChord {
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** KeyboardEvent.code, for keys whose meaning does not depend on the layout's shift state. */
  readonly code?: string;
  /** KeyboardEvent.key, for named keys such as Enter or F5. */
  readonly key?: string;
}

/** The parts of a KeyboardEvent that matching needs. */
export interface KeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

const punctuationCodes: Readonly<Record<string, string>> = {
  '\\': 'Backslash',
  '/': 'Slash',
  ',': 'Comma',
  '.': 'Period',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '-': 'Minus',
  '=': 'Equal',
  '`': 'Backquote',
};

const namedKeys: Readonly<Record<string, string>> = {
  plus: '+',
  space: ' ',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

/**
 * Parses an accelerator. CmdOrCtrl means Cmd on macOS and Ctrl elsewhere.
 * Returns null for syntax this matcher does not support, so a bad keybinding
 * is ignored instead of matching the wrong keys.
 */
export function parseAccelerator(accelerator: string, isMac: boolean): KeyChord | null {
  const parts = accelerator.split('+');
  // "CmdOrCtrl++" names the plus key with an empty last part.
  if (accelerator.endsWith('++')) parts.splice(parts.length - 2, 2, 'Plus');
  const keyPart = parts.pop();
  if (keyPart === undefined || keyPart === '') return null;
  let ctrl = false;
  let meta = false;
  let alt = false;
  let shift = false;
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case 'cmdorctrl':
      case 'commandorcontrol':
        if (isMac) meta = true;
        else ctrl = true;
        break;
      case 'cmd':
      case 'command':
      case 'super':
      case 'meta':
        meta = true;
        break;
      case 'ctrl':
      case 'control':
        ctrl = true;
        break;
      case 'alt':
      case 'option':
        alt = true;
        break;
      case 'shift':
        shift = true;
        break;
      default:
        return null;
    }
  }
  const modifiers = { ctrl, meta, alt, shift };
  if (/^[a-z]$/i.test(keyPart)) return { ...modifiers, code: `Key${keyPart.toUpperCase()}` };
  if (/^[0-9]$/.test(keyPart)) return { ...modifiers, code: `Digit${keyPart}` };
  const punctuation = punctuationCodes[keyPart];
  if (punctuation) return { ...modifiers, code: punctuation };
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(keyPart)) {
    return { ...modifiers, key: keyPart.toUpperCase() };
  }
  const named = namedKeys[keyPart.toLowerCase()];
  return named ? { ...modifiers, key: named } : null;
}

/** True when the event's modifiers and key are exactly those of the chord. */
export function matchesChord(event: KeyEventLike, chord: KeyChord): boolean {
  if (
    event.ctrlKey !== chord.ctrl ||
    event.metaKey !== chord.meta ||
    event.altKey !== chord.alt ||
    event.shiftKey !== chord.shift
  ) {
    return false;
  }
  if (chord.code !== undefined) return event.code === chord.code;
  return event.key === chord.key;
}

/** Parses and matches in one step. Prefer parsing once for repeated checks. */
export function matchesAccelerator(
  event: KeyEventLike,
  accelerator: string,
  isMac: boolean,
): boolean {
  const chord = parseAccelerator(accelerator, isMac);
  return chord !== null && matchesChord(event, chord);
}

const codeToSymbol: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(punctuationCodes).map(([symbol, code]) => [code, symbol]),
);

const namedKeyLabels: Readonly<Record<string, string>> = {
  Delete: 'Del',
  Escape: 'Esc',
  ' ': 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};

function formatKeyLabel(chord: KeyChord): string {
  if (chord.code !== undefined) {
    if (chord.code.startsWith('Key')) return chord.code.slice(3);
    if (chord.code.startsWith('Digit')) return chord.code.slice(5);
    return codeToSymbol[chord.code] ?? chord.code;
  }
  const key = chord.key ?? '';
  return namedKeyLabels[key] ?? key;
}

/**
 * Formats an Electron accelerator for display (for example `⌘N` or `⌃⇧\`` on
 * macOS, `Ctrl+N` or `Ctrl+Shift+\`` elsewhere). Returns the input unchanged
 * if `parseAccelerator` cannot parse it.
 */
export function formatAccelerator(accelerator: string, isMac: boolean): string {
  const chord = parseAccelerator(accelerator, isMac);
  if (!chord) return accelerator;
  const key = formatKeyLabel(chord);
  if (isMac) {
    // Apple modifier order: control, option, shift, command.
    let prefix = '';
    if (chord.ctrl) prefix += '⌃';
    if (chord.alt) prefix += '⌥';
    if (chord.shift) prefix += '⇧';
    if (chord.meta) prefix += '⌘';
    return prefix + key;
  }
  const parts: string[] = [];
  if (chord.ctrl) parts.push('Ctrl');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  if (chord.meta) parts.push('Meta');
  parts.push(key);
  return parts.join('+');
}
