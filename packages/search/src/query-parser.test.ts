import { describe, expect, it } from 'vitest';
import { formatKeybinding } from './keybinding';
import { parseGoToQuery } from './query-parser';

describe('parseGoToQuery', () => {
  it('reads plain text as a file query', () => {
    expect(parseGoToQuery('wbtsx')).toEqual({ kind: 'file', query: 'wbtsx' });
    expect(parseGoToQuery('')).toEqual({ kind: 'file', query: '' });
    expect(parseGoToQuery('src/a b.ts')).toEqual({ kind: 'file', query: 'src/a b.ts' });
  });

  it('reads > as a command query', () => {
    expect(parseGoToQuery('>new tab')).toEqual({ kind: 'command', query: 'new tab' });
    expect(parseGoToQuery('> new')).toEqual({ kind: 'command', query: 'new' });
    expect(parseGoToQuery('>')).toEqual({ kind: 'command', query: '' });
  });

  it('reads @ as a symbol query', () => {
    expect(parseGoToQuery('@intro')).toEqual({ kind: 'symbol', query: 'intro' });
    expect(parseGoToQuery('@')).toEqual({ kind: 'symbol', query: '' });
  });

  it('reads :line and :line:column', () => {
    expect(parseGoToQuery(':42')).toEqual({ kind: 'line', line: 42 });
    expect(parseGoToQuery(':42:7')).toEqual({ kind: 'line', line: 42, column: 7 });
    expect(parseGoToQuery(':')).toEqual({ kind: 'line', line: null });
    expect(parseGoToQuery(':abc')).toEqual({ kind: 'line', line: null });
    expect(parseGoToQuery(':0')).toEqual({ kind: 'line', line: null });
  });

  it('reads name:line as a file at a line', () => {
    expect(parseGoToQuery('file.ts:42')).toEqual({ kind: 'file', query: 'file.ts', line: 42 });
    expect(parseGoToQuery('src/file.ts:42:3')).toEqual({
      kind: 'file',
      query: 'src/file.ts',
      line: 42,
      column: 3,
    });
  });

  it('ignores a trailing colon without a number', () => {
    expect(parseGoToQuery('file.ts:')).toEqual({ kind: 'file', query: 'file.ts' });
    expect(parseGoToQuery('file.ts:0')).toEqual({ kind: 'file', query: 'file.ts:0' });
  });
});

describe('formatKeybinding', () => {
  it('uses symbols on macOS', () => {
    expect(formatKeybinding('CmdOrCtrl+Shift+P', true)).toBe('⇧⌘P');
    expect(formatKeybinding('CmdOrCtrl+P', true)).toBe('⌘P');
    expect(formatKeybinding('Alt+Ctrl+K', true)).toBe('⌃⌥K');
  });

  it('uses words elsewhere', () => {
    expect(formatKeybinding('CmdOrCtrl+Shift+P', false)).toBe('Ctrl+Shift+P');
    expect(formatKeybinding('Alt+F4', false)).toBe('Alt+F4');
  });
});
