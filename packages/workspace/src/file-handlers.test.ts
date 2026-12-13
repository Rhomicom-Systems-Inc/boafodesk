import { describe, expect, it } from 'vitest';
import type { FileHandler } from '@boafodesk/contracts';
import {
  acceptingHandlers,
  baseName,
  chooseFileHandler,
  extensionOf,
  resolveFileHandler,
} from './file-handlers';

function handler(
  kindId: string,
  priority: number,
  extensions: readonly string[] | '*',
  maxBytes?: number,
): FileHandler {
  return {
    kindId,
    priority,
    extensions,
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    createInit: (path) => ({ path }),
    pathOf: () => null,
  };
}

const code = handler('code', 0, '*', 1000);
const markdown = handler('markdown', 10, ['md', 'markdown'], 500);

describe('extensionOf', () => {
  it('returns the lower-case extension of the file name only', () => {
    expect(extensionOf('/notes/Read.ME.MD')).toBe('md');
    expect(extensionOf('C:\\docs\\a.Txt')).toBe('txt');
    expect(extensionOf('/a.b/Makefile')).toBe('');
    expect(extensionOf('/home/me/.gitignore')).toBe('');
  });

  it('takes the base name with either separator', () => {
    expect(baseName('/a/b/c.md')).toBe('c.md');
    expect(baseName('C:\\a\\c.md')).toBe('c.md');
  });
});

describe('chooseFileHandler', () => {
  const handlers = [code, markdown];

  it('prefers the higher priority', () => {
    expect(chooseFileHandler(handlers, '/a/b.md', 10)).toBe(markdown);
  });

  it('falls back to a catch-all handler for other extensions', () => {
    expect(chooseFileHandler(handlers, '/a/b.ts', 10)).toBe(code);
  });

  it('skips handlers whose size limit the file exceeds', () => {
    expect(chooseFileHandler(handlers, '/a/b.md', 800)).toBe(code);
    expect(chooseFileHandler(handlers, '/a/b.md', 5000)).toBeNull();
  });

  it('honors an explicit kind', () => {
    expect(chooseFileHandler(handlers, '/a/b.md', 10, 'code')).toBe(code);
    expect(chooseFileHandler(handlers, '/a/b.ts', 10, 'markdown')).toBeNull();
  });

  it('keeps registration order on a tie', () => {
    const first = handler('first', 5, '*');
    const second = handler('second', 5, '*');
    expect(chooseFileHandler([first, second], '/x', 1)).toBe(first);
  });
});

describe('resolveFileHandler', () => {
  const pdf: FileHandler = { ...handler('pdf', 10, ['pdf'], 100), finalWhenTooLarge: true };
  const preview = handler('preview', -10, ['html'], 100);

  it('returns the winning handler when the file fits', () => {
    expect(resolveFileHandler([code, pdf], '/a.pdf', 50)).toEqual({
      handler: pdf,
      tooLarge: false,
    });
  });

  it('refuses a file over a final handler limit instead of falling through', () => {
    expect(resolveFileHandler([code, pdf], '/a.pdf', 500)).toEqual({
      handler: pdf,
      tooLarge: true,
    });
  });

  it('falls through when the winning handler is not final', () => {
    expect(resolveFileHandler([code, markdown], '/a.md', 800)).toEqual({
      handler: code,
      tooLarge: false,
    });
  });

  it('only checks the final rule against the handler that would win', () => {
    expect(resolveFileHandler([code, preview], '/a.html', 500)).toEqual({
      handler: code,
      tooLarge: false,
    });
  });
});

describe('acceptingHandlers', () => {
  it('lists one handler per kind, highest priority first, within size', () => {
    const preview = handler('preview', -10, ['html'], 100);
    expect(acceptingHandlers([code, preview, markdown], '/a.html', 50)).toEqual([code, preview]);
    expect(acceptingHandlers([code, preview], '/a.html', 500)).toEqual([code]);
  });
});
