import { describe, expect, it } from 'vitest';
import {
  formatAccelerator,
  matchesAccelerator,
  parseAccelerator,
  type KeyEventLike,
} from './accelerator';

function key(
  code: string,
  keyValue: string,
  modifiers: Partial<Pick<KeyEventLike, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {},
): KeyEventLike {
  return {
    code,
    key: keyValue,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

describe('parseAccelerator', () => {
  it('maps CmdOrCtrl to Cmd on macOS and Ctrl elsewhere', () => {
    expect(parseAccelerator('CmdOrCtrl+S', true)).toMatchObject({ meta: true, ctrl: false });
    expect(parseAccelerator('CmdOrCtrl+S', false)).toMatchObject({ meta: false, ctrl: true });
    expect(parseAccelerator('CommandOrControl+S', false)).toMatchObject({ ctrl: true });
  });

  it('uses physical key codes for letters, digits and punctuation', () => {
    expect(parseAccelerator('Ctrl+g', false)).toMatchObject({ code: 'KeyG' });
    expect(parseAccelerator('Alt+1', false)).toMatchObject({ code: 'Digit1', alt: true });
    expect(parseAccelerator('CmdOrCtrl+\\', true)).toMatchObject({ code: 'Backslash' });
  });

  it('understands named keys and the plus key', () => {
    expect(parseAccelerator('Shift+F5', false)).toMatchObject({ key: 'F5', shift: true });
    expect(parseAccelerator('Ctrl+Up', false)).toMatchObject({ key: 'ArrowUp' });
    expect(parseAccelerator('CmdOrCtrl+Plus', false)).toMatchObject({ key: '+' });
    expect(parseAccelerator('CmdOrCtrl++', false)).toMatchObject({ key: '+', ctrl: true });
  });

  it('refuses syntax it does not know', () => {
    expect(parseAccelerator('', false)).toBeNull();
    expect(parseAccelerator('Ctrl+', false)).toBeNull();
    expect(parseAccelerator('Hyper+S', false)).toBeNull();
    expect(parseAccelerator('Ctrl+Nope', false)).toBeNull();
  });
});

describe('matchesAccelerator', () => {
  it('matches Cmd+S on macOS but not Ctrl+S', () => {
    expect(matchesAccelerator(key('KeyS', 's', { metaKey: true }), 'CmdOrCtrl+S', true)).toBe(true);
    expect(matchesAccelerator(key('KeyS', 's', { ctrlKey: true }), 'CmdOrCtrl+S', true)).toBe(
      false,
    );
  });

  it('matches Ctrl+S elsewhere', () => {
    expect(matchesAccelerator(key('KeyS', 's', { ctrlKey: true }), 'CmdOrCtrl+S', false)).toBe(
      true,
    );
  });

  it('requires the exact set of modifiers', () => {
    const save = 'CmdOrCtrl+S';
    const saveAs = 'CmdOrCtrl+Shift+S';
    const shifted = key('KeyS', 'S', { ctrlKey: true, shiftKey: true });
    expect(matchesAccelerator(shifted, save, false)).toBe(false);
    expect(matchesAccelerator(shifted, saveAs, false)).toBe(true);
  });

  it('matches letters by position, whatever character Alt or Option produces', () => {
    const optionF = key('KeyF', 'ƒ', { metaKey: true, altKey: true });
    expect(matchesAccelerator(optionF, 'CmdOrCtrl+Alt+F', true)).toBe(true);
  });

  it('matches named keys by key value', () => {
    expect(matchesAccelerator(key('F5', 'F5'), 'F5', false)).toBe(true);
    expect(matchesAccelerator(key('Enter', 'Enter'), 'Return', false)).toBe(true);
    expect(matchesAccelerator(key('KeyA', 'a'), 'F5', false)).toBe(false);
  });
});

describe('formatAccelerator', () => {
  it('formats shortcuts in Apple modifier order on macOS', () => {
    expect(formatAccelerator('CmdOrCtrl+N', true)).toBe('⌘N');
    expect(formatAccelerator('Ctrl+Shift+`', true)).toBe('⌃⇧`');
    expect(formatAccelerator('CmdOrCtrl+Alt+T', true)).toBe('⌥⌘T');
    expect(formatAccelerator('CmdOrCtrl+Alt+K', true)).toBe('⌥⌘K');
    expect(formatAccelerator('CmdOrCtrl+,', true)).toBe('⌘,');
    expect(formatAccelerator('CmdOrCtrl+\\', true)).toBe('⌘\\');
  });

  it('formats shortcuts with Ctrl/Alt/Shift elsewhere', () => {
    expect(formatAccelerator('CmdOrCtrl+N', false)).toBe('Ctrl+N');
    expect(formatAccelerator('Ctrl+Shift+`', false)).toBe('Ctrl+Shift+`');
    expect(formatAccelerator('CmdOrCtrl+Alt+T', false)).toBe('Ctrl+Alt+T');
    expect(formatAccelerator('CmdOrCtrl+Alt+K', false)).toBe('Ctrl+Alt+K');
    expect(formatAccelerator('CmdOrCtrl+Delete', false)).toBe('Ctrl+Del');
    expect(formatAccelerator('Alt+1', false)).toBe('Alt+1');
  });

  it('returns unparsed input unchanged', () => {
    expect(formatAccelerator('Hyper+S', true)).toBe('Hyper+S');
  });
});
